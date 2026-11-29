import "server-only";
import { syncZrCatalog, zrCredentials } from "../courier/zr/provider";
import type { JobFn } from "./runner";

/*
 * Jobs callable through /api/v1/internal/cron/<name>. Only implemented jobs
 * are listed; later milestones add meta-sync (M3), capi-dispatch (M2),
 * zr-parcel-sync (M3), intelligence-run (M5).
 */
export const JOBS: Record<string, JobFn> = {
  /** Refreshes OUR ZR Express status catalogue (no-op when unchanged or not configured). */
  "zr-catalog-sync": async () => {
    if (!(await zrCredentials())) return { status: "skipped", reason: "zr_not_configured" };
    const r = await syncZrCatalog({ id: null }, "cron");
    return { created: r.created, version: r.version, newStates: r.newStates, removedStates: r.removedStates };
  },
};
