import "server-only";
import { syncZrCatalog, zrCredentials } from "../courier/zr/provider";
import { syncZrParcels, syncZrPayments } from "../courier/zr/sync";
import { readSecret } from "../integrations/store";
import { dispatchCapi } from "../meta/capi/dispatch";
import { syncAccounts, syncBreakdowns, syncEntities, syncInsights } from "../meta/sync";
import type { JobFn } from "./runner";
import { createIntelligenceRun, defaultComparison } from "../intelligence/runs";
import { addDays } from "../intelligence/engine";
import { localDay } from "../finance/loaders";

/*
 * Jobs callable through /api/v1/internal/cron/<name> (and some admin buttons).
 * Every job is a no-op ("skipped") while its integration is not configured.
 *
 * Suggested schedule (see DEPLOYMENT.md §8b):
 *   capi-dispatch    every 5 min      zr-parcel-sync   every 30 min
 *   meta-sync        hourly           zr-payment-sync  daily
 *   meta-resync      daily (28 days)  zr-catalog-sync  daily
 *   meta-breakdowns  daily            intelligence-run daily (last 7 days)
 */

const SYSTEM = { id: null } as const;
const metaReady = async () => Boolean(await readSecret("meta", "system_user_token"));

export const JOBS: Record<string, JobFn> = {
  /** Delivers / retries queued Conversions API events (no-op while the Conversions API is off). */
  "capi-dispatch": async () => dispatchCapi(),

  /** Accounts + entities + rolling re-sync of recent insights (Meta revises recent days). */
  "meta-sync": async () => {
    if (!(await metaReady())) return { status: "skipped", reason: "meta_not_configured" };
    const accounts = await syncAccounts("cron", SYSTEM);
    const entities = await syncEntities("cron", SYSTEM);
    const insights = await syncInsights("cron", SYSTEM);
    return { accounts, entities, insights };
  },
  /** Wider weekly-style re-sync window (28 days) to capture late attribution. */
  "meta-resync": async () => {
    if (!(await metaReady())) return { status: "skipped", reason: "meta_not_configured" };
    return { insights: await syncInsights("cron", SYSTEM, { days: 28 }) };
  },
  "meta-breakdowns": async () => {
    if (!(await metaReady())) return { status: "skipped", reason: "meta_not_configured" };
    return { breakdowns: await syncBreakdowns("cron", SYSTEM) };
  },

  /** Refreshes OUR ZR Express status catalogue (no-op when unchanged or not configured). */
  "zr-catalog-sync": async () => {
    if (!(await zrCredentials())) return { status: "skipped", reason: "zr_not_configured" };
    const r = await syncZrCatalog(SYSTEM, "cron");
    return { created: r.created, version: r.version, newStates: r.newStates, removedStates: r.removedStates };
  },
  "zr-parcel-sync": async () => {
    if (!(await zrCredentials())) return { status: "skipped", reason: "zr_not_configured" };
    return syncZrParcels("cron", SYSTEM);
  },
  /** Daily analysis of the last 7 days vs the 7 before (recommendations only — never an action). */
  "intelligence-run": async () => {
    if (!(await metaReady())) return { status: "skipped", reason: "meta_not_configured" };
    const to = localDay(new Date());
    const from = addDays(to, -6);
    const r = await createIntelligenceRun({ from, to, ...defaultComparison(from, to) }, SYSTEM);
    return { runId: r.run.id, recommendations: r.result.recommendations.length };
  },
  "zr-payment-sync": async () => {
    if (!(await zrCredentials())) return { status: "skipped", reason: "zr_not_configured" };
    return syncZrPayments("cron", SYSTEM);
  },
};
