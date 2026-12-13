import { route } from "@/server/lib/http";
import { adminPackQuery, packSchema } from "@/server/validation";
import { adminListPacks, createPack } from "@/server/services/admin-packs";
import { actorOf, invalidatePacks } from "@/server/lib/route-helpers";

export const GET = route({ auth: { permission: "catalog:read" } }, async (ctx) => adminListPacks(ctx.query(adminPackQuery)));

export const POST = route({ auth: { permission: "catalog:write" }, maxBody: 64 * 1024 }, async (ctx) => {
  const pack = await createPack(await ctx.body(packSchema), actorOf(ctx));
  invalidatePacks(pack.slug);
  return Response.json({ pack }, { status: 201 });
});
