import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { getDb } from "@/server/db/client";
import { mappingReplaceSchema } from "@/server/validation-finance";
import { activeMapping, replaceMapping } from "@/server/courier/catalog";

export const GET = route({ auth: { permission: "orders:read" } }, async () => {
  const m = await activeMapping(await getDb(), "zr_express");
  return {
    version: m ? { id: m.version.id, version: m.version.version, note: m.version.note, createdAt: m.version.createdAt.toISOString(), catalogVersionId: m.version.catalogVersionId } : null,
    rules: m?.rules ?? [],
  };
});

/** New mapping version; every value must exist in the active catalogue (no free text). */
export const PUT = route({ auth: { permission: "integrations:manage" } }, async (ctx) => {
  const body = await ctx.body(mappingReplaceSchema);
  const v = await inTx((tx) => replaceMapping(tx, "zr_express", body.rules, body.note, actorOf(ctx)));
  return { version: v.version };
});
