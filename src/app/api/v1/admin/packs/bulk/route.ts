import { route } from "@/server/lib/http";
import { packBulkSchema } from "@/server/validation";
import { bulkUpdatePacks } from "@/server/services/admin-packs";
import { actorOf, invalidatePacks } from "@/server/lib/route-helpers";

export const POST = route({ auth: { permission: "catalog:write" } }, async (ctx) => {
  const { ids, patch } = await ctx.body(packBulkSchema);
  const result = await bulkUpdatePacks(ids, patch, actorOf(ctx));
  invalidatePacks();
  for (const slug of result.slugs) invalidatePacks(slug);
  return { updated: result.updated };
});
