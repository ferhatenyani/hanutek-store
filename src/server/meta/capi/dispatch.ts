import "server-only";
import { after } from "next/server";
import { and, eq, inArray, lte, or, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { capiEvents } from "../../db/schema-meta";
import { readSecret } from "../../integrations/store";
import { log } from "../../lib/logger";
import { graphPost, isRetryable, type GraphResult } from "../graph";
import { capiConfig } from "./outbox";

/*
 * Delivers queued Conversions API events to POST /{pixel_id}/events.
 *  - claims rows atomically (FOR UPDATE SKIP LOCKED + a 10-minute claim lease),
 *    so after() and the cron job never send the same row twice;
 *  - batches of ≤ 1000 per test_event_code;
 *  - a rejected batch is retried event by event to isolate the bad one;
 *  - retryable failures back off (1 min → 24 h), then dead-letter after MAX_ATTEMPTS;
 *  - events older than 7 days are dead-lettered (Meta refuses them).
 */

export const MAX_ATTEMPTS = 8;
const BACKOFF_SEC = [60, 300, 1800, 7200, 21600, 43200, 86400, 86400];
const MAX_AGE_SEC = 7 * 86400;
const CLAIM_SEC = 600;

type Row = typeof capiEvents.$inferSelect;

export interface DispatchOptions {
  limit?: number;
  fetch?: typeof fetch;
  /** Restrict to some events (e.g. the order just placed), by event_id. */
  eventIds?: string[];
}

export async function dispatchCapi(opts: DispatchOptions = {}) {
  const cfg = await capiConfig();
  if (!cfg) return { status: "skipped" as const, reason: "capi_disabled", sent: 0, failed: 0, dead: 0 };
  const token = await readSecret("meta", "capi_token");
  if (!token) return { status: "skipped" as const, reason: "capi_token_missing", sent: 0, failed: 0, dead: 0 };

  const rows = await claim(Math.min(opts.limit ?? 1000, 5000), opts.eventIds);
  const stats = { sent: 0, failed: 0, dead: 0 };
  const now = Math.floor(Date.now() / 1000);
  const fresh: Row[] = [];
  for (const r of rows) {
    if (now - Math.floor(r.eventTime.getTime() / 1000) > MAX_AGE_SEC) {
      await finish([r], "dead", { lastError: "Événement de plus de 7 jours : refusé par Meta" });
      stats.dead++;
    } else fresh.push(r);
  }
  const groups = new Map<string, Row[]>();
  for (const r of fresh) groups.set(r.testEventCode ?? "", [...(groups.get(r.testEventCode ?? "") ?? []), r]);
  for (const [testCode, group] of groups) {
    for (let i = 0; i < group.length; i += 1000) await sendBatch(group.slice(i, i + 1000), testCode, cfg.pixelId, token, opts.fetch, stats);
  }
  return { status: "succeeded" as const, claimed: rows.length, ...stats };
}

async function claim(limit: number, eventIds?: string[]): Promise<Row[]> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const due = or(
      and(inArray(capiEvents.status, ["pending", "failed"]), lte(capiEvents.nextAttemptAt, sql`now()`)),
      and(eq(capiEvents.status, "sending"), lte(capiEvents.nextAttemptAt, sql`now()`)), // claim expired (crash)
    );
    const picked = await tx
      .select({ id: capiEvents.id })
      .from(capiEvents)
      .where(eventIds?.length ? and(due, inArray(capiEvents.eventId, eventIds)) : due)
      .orderBy(capiEvents.createdAt)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (picked.length === 0) return [];
    return tx
      .update(capiEvents)
      .set({ status: "sending", attempts: sql`${capiEvents.attempts} + 1`, nextAttemptAt: sql`now() + make_interval(secs => ${CLAIM_SEC})` })
      .where(inArray(capiEvents.id, picked.map((p) => p.id)))
      .returning();
  });
}

async function finish(rows: Row[], status: "sent" | "failed" | "dead", patch: { lastError?: string | null; metaResponse?: unknown }) {
  if (rows.length === 0) return;
  const db = await getDb();
  const ids = rows.map((r) => r.id);
  if (status === "failed") {
    // per-row backoff from its own attempt count
    for (const r of rows) {
      const terminal = r.attempts >= MAX_ATTEMPTS;
      await db
        .update(capiEvents)
        .set({
          status: terminal ? "dead" : "failed",
          lastError: patch.lastError ?? null,
          metaResponse: (patch.metaResponse ?? null) as never,
          nextAttemptAt: sql`now() + make_interval(secs => ${BACKOFF_SEC[Math.min(r.attempts - 1, BACKOFF_SEC.length - 1)]})`,
        })
        .where(eq(capiEvents.id, r.id));
    }
    return;
  }
  await db
    .update(capiEvents)
    .set({ status, lastError: patch.lastError ?? null, metaResponse: (patch.metaResponse ?? null) as never, ...(status === "sent" ? { sentAt: new Date() } : {}) })
    .where(inArray(capiEvents.id, ids));
}

const describe = (r: GraphResult) =>
  `${r.error?.message ?? `HTTP ${r.status}`}${r.error?.code !== undefined ? ` (code ${r.error.code}${r.error.error_subcode ? `/${r.error.error_subcode}` : ""})` : ""}${r.error?.fbtrace_id ? ` · fbtrace ${r.error.fbtrace_id}` : ""}`;

async function sendBatch(batch: Row[], testCode: string, pixelId: string, token: string, f: typeof fetch | undefined, stats: { sent: number; failed: number; dead: number }) {
  const res = await graphPost<{ events_received?: number; fbtrace_id?: string; messages?: unknown[] }>(
    `${pixelId}/events`,
    { data: batch.map((r) => r.payload), ...(testCode ? { test_event_code: testCode } : {}) },
    { token, fetch: f },
  );
  if (res.ok) {
    await finish(batch, "sent", { metaResponse: res.body });
    stats.sent += batch.length;
    return;
  }
  if (isRetryable(res)) {
    await finish(batch, "failed", { lastError: describe(res), metaResponse: res.body });
    const dead = batch.filter((r) => r.attempts >= MAX_ATTEMPTS).length;
    stats.dead += dead;
    stats.failed += batch.length - dead;
    log.warn("capi_batch_retry", { size: batch.length, status: res.status, code: res.error?.code });
    return;
  }
  // non-retryable rejection: isolate the offending event(s)
  if (batch.length > 1) {
    for (const r of batch) await sendBatch([r], testCode, pixelId, token, f, stats);
    return;
  }
  await finish(batch, "dead", { lastError: describe(res), metaResponse: res.body });
  stats.dead++;
  log.warn("capi_event_rejected", { eventId: batch[0].eventId, status: res.status, code: res.error?.code });
}

/** after() helper: try to deliver specific events right after the response; the cron job retries the rest. */
export function dispatchSoon(ids: (string | null | undefined)[]) {
  const list = ids.filter((x): x is string => Boolean(x));
  if (list.length === 0) return;
  try {
    after(() => dispatchCapi({ eventIds: list }).then(() => undefined, (err) => log.error("capi_dispatch_failed", { err })));
  } catch {
    /* outside a Next request scope (tests, scripts): the cron job delivers */
  }
}
