import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { discoverAdAccounts } from "@/server/meta/sync";

/** Ad accounts reachable with the token (read-only), so the admin can register the right one. */
export const GET = route({ auth: { permission: "integrations:manage" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async () => ({
  items: await discoverAdAccounts(),
}));
