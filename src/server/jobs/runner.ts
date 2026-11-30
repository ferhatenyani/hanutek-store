import "server-only";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { jobLeases, jobRuns } from "../db/schema-system";
import { log } from "../lib/logger";

/*
 * Scheduled jobs without a worker: an HTTP trigger (systemd timer / Vercel
 * Cron → /api/v1/internal/cron/<job>) runs one bounded chunk of work. A
 * Postgres lease guarantees two runs of the same job never overlap, across
 * every app instance.
 */

export async function acquireLease(name: string, ttlSec: number, holder: string = randomUUID()): Promise<string | null> {
  const db = await getDb();
  const res = await db.execute<{ holder: string }>(sql`
    insert into job_leases (name, holder, expires_at, acquired_at)
    values (${name}, ${holder}, now() + make_interval(secs => ${ttlSec}), now())
    on conflict (name) do update set holder = excluded.holder, expires_at = excluded.expires_at, acquired_at = now()
      where job_leases.expires_at <= now()
    returning holder`);
  return res.rows[0]?.holder === holder ? holder : null;
}

export async function releaseLease(name: string, holder: string) {
  const db = await getDb();
  await db.delete(jobLeases).where(and(eq(jobLeases.name, name), eq(jobLeases.holder, holder)));
}

export type JobResult = Record<string, unknown> & { status?: "succeeded" | "skipped" };
export type JobFn = () => Promise<JobResult>;

/** Runs `fn` under the job's lease and records a job_runs row. Returns null when another run holds the lease. */
export async function runJob(name: string, trigger: "cron" | "manual", fn: JobFn, ttlSec = 15 * 60) {
  const holder = await acquireLease(name, ttlSec);
  const db = await getDb();
  if (!holder) {
    await db.insert(jobRuns).values({ name, trigger, status: "skipped", result: { reason: "lease_held" }, finishedAt: new Date() });
    return { status: "skipped" as const, reason: "lease_held" };
  }
  const [run] = await db.insert(jobRuns).values({ name, trigger, status: "running" }).returning({ id: jobRuns.id });
  try {
    const result = await fn();
    const status = result.status ?? "succeeded";
    await db.update(jobRuns).set({ status, result, finishedAt: new Date() }).where(eq(jobRuns.id, run.id));
    return { ...result, status };
  } catch (err) {
    log.error("job_failed", { job: name, err });
    await db.update(jobRuns).set({ status: "failed", error: (err as Error).message?.slice(0, 500), finishedAt: new Date() }).where(eq(jobRuns.id, run.id));
    throw err;
  } finally {
    await releaseLease(name, holder);
  }
}
