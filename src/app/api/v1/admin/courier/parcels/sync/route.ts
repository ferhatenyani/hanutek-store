import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { actorOf } from "@/server/lib/route-helpers";
import { runJob } from "@/server/jobs/runner";
import { syncZrParcels } from "@/server/courier/zr/sync";

/** Poll ZR Express now for open orders (read-only; same lease as the cron job). */
export const POST = route({ auth: { permission: "integrations:manage" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async (ctx) => {
  const actor = actorOf(ctx);
  return { result: await runJob("zr-parcel-sync", "manual", async () => ({ ...(await syncZrParcels("manual", actor)) })) };
});
