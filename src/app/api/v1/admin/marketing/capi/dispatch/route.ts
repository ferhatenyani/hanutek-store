import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { runJob } from "@/server/jobs/runner";
import { dispatchCapi } from "@/server/meta/capi/dispatch";

/** "Envoyer maintenant": delivers queued Conversions API events (same job as the cron, never overlapping). */
export const POST = route({ auth: { permission: "marketing:write" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async () => ({
  result: await runJob("capi-dispatch", "manual", () => dispatchCapi()),
}));
