import { route, validate } from "@/server/lib/http";
import { packPatchSchema, uuid } from "@/server/validation";
import { adminGetPack, archivePack, updatePack } from "@/server/services/admin-packs";
import { actorOf, invalidatePacks } from "@/server/lib/route-helpers";

export const GET = route<{ id: string }>({ auth: { permission: "catalog:read" } }, async (ctx) => ({
  pack: await adminGetPack(validate(uuid, ctx.params.id)),
}));

export const PATCH = route<{ id: string }>({ auth: { permission: "catalog:write" }, maxBody: 64 * 1024 }, async (ctx) => {
  const patch = await ctx.body(packPatchSchema);
  const pack = await updatePack(validate(uuid, ctx.params.id), patch, actorOf(ctx));
  invalidatePacks(pack.slug);
  return { pack };
});

/** Soft delete: archives the pack. */
export const DELETE = route<{ id: string }>({ auth: { permission: "catalog:write" } }, async (ctx) => {
  await archivePack(validate(uuid, ctx.params.id), actorOf(ctx));
  invalidatePacks();
  return { ok: true };
});
