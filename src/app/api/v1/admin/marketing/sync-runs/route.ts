import { route } from "@/server/lib/http";
import { freshness, recentRuns } from "@/server/meta/sync";

/** Synchronisation history + data freshness per provider and scope (Meta and ZR Express). */
export const GET = route({ auth: { permission: "marketing:read" } }, async () => ({ freshness: await freshness(), runs: await recentRuns(100) }));
