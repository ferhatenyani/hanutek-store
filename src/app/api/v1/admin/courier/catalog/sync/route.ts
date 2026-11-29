import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { actorOf } from "@/server/lib/route-helpers";
import { syncZrCatalog } from "@/server/courier/zr/provider";

/** "Synchroniser le catalogue": fetch our ZR workflow now (read-only call). */
export const POST = route({ auth: { permission: "integrations:manage" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async (ctx) =>
  syncZrCatalog(actorOf(ctx), "manual"),
);
