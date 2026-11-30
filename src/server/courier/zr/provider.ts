import "server-only";
import { eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { syncErrors, syncRuns } from "../../db/schema-system";
import { AppError } from "../../lib/errors";
import type { AuditActor } from "../../services/audit";
import { getSettings, readSecret } from "../../integrations/store";
import { importCatalog, pickWorkflow, type ImportResult } from "../catalog";
import { ZrClient, type ZrClientOptions, type ZrCredentials } from "./client";

/*
 * ZR Express adapter entry points. DORMANT until an admin enters the tenant id
 * (settings) and the API key (encrypted secret) of OUR ZR account. Nothing
 * here writes to ZR. Parcel polling and payment fetching are built in M3 on
 * the same client.
 */

export async function zrCredentials(): Promise<ZrCredentials | null> {
  const { config } = await getSettings("zr_express");
  if (!config.tenantId) return null;
  const apiKey = await readSecret("zr_express", "api_key");
  if (!apiKey) return null;
  return { tenantId: config.tenantId, apiKey, baseUrl: config.baseUrl };
}

export async function zrStatus() {
  const { enabled, config } = await getSettings("zr_express");
  const creds = await zrCredentials();
  return { enabled, configured: Boolean(creds), tenantId: config.tenantId ?? null, baseUrl: config.baseUrl };
}

async function requireClient(opts?: ZrClientOptions) {
  const creds = await zrCredentials();
  if (!creds) throw new AppError("NOT_CONFIGURED", "ZR Express credentials are not configured");
  return { client: new ZrClient(creds, opts), creds };
}

/** Lightweight credential check (one workflow page). */
export async function testZrConnection(opts?: ZrClientOptions) {
  const { client } = await requireClient(opts);
  const workflows = await client.searchWorkflows(1);
  return { ok: true, workflows: workflows.length };
}

/**
 * Fetches the workflow of OUR tenant and stores it as a catalogue version
 * (no-op when unchanged). Logged in sync_runs (data freshness).
 */
export async function syncZrCatalog(actor: AuditActor, trigger: "cron" | "manual", opts?: ZrClientOptions): Promise<ImportResult> {
  const { client, creds } = await requireClient(opts);
  const db = await getDb();
  const [run] = await db.insert(syncRuns).values({ provider: "zr_express", scope: "catalog", trigger, startedBy: actor.id }).returning({ id: syncRuns.id });
  try {
    const workflows = await client.searchWorkflows();
    const workflow = pickWorkflow(workflows);
    const result = await db.transaction((tx) => importCatalog(tx, { provider: "zr_express", tenantRef: creds.tenantId, workflow, raw: workflow }, actor));
    await db
      .update(syncRuns)
      .set({
        status: "succeeded",
        apiCalls: client.calls,
        itemsRead: workflow.states?.length ?? 0,
        itemsWritten: result.created ? (workflow.states?.length ?? 0) : 0,
        summary: { created: result.created, version: result.version, newStates: result.newStates, removedStates: result.removedStates, workflows: workflows.length },
        finishedAt: new Date(),
      })
      .where(eq(syncRuns.id, run.id));
    return result;
  } catch (err) {
    const e = err instanceof AppError ? err : new AppError("UPSTREAM_ERROR", (err as Error).message);
    await db.insert(syncErrors).values({ syncRunId: run.id, category: String(e.details?.category ?? "unknown"), message: e.message.slice(0, 500) });
    await db.update(syncRuns).set({ status: "failed", apiCalls: client.calls, errorCount: 1, finishedAt: new Date() }).where(eq(syncRuns.id, run.id));
    throw e;
  }
}
