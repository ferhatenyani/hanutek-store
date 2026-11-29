import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { actorOf } from "@/server/lib/route-helpers";
import { runJob } from "@/server/jobs/runner";
import { syncZrPayments } from "@/server/courier/zr/sync";

/** Fetch ZR supplier payments now: stored raw as transfers "à vérifier", never allocated automatically. */
export const POST = route({ auth: { permission: "finance:write" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async (ctx) => {
  const actor = actorOf(ctx);
  return { result: await runJob("zr-payment-sync", "manual", async () => ({ ...(await syncZrPayments("manual", actor)) })) };
});
