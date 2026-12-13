import { route, validate } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { setQtySchema, uuid } from "@/server/validation";
import { setPackQty } from "@/server/services/cart";
import { cartOwner } from "@/server/lib/route-helpers";

export const PATCH = route<{ packId: string }>({ auth: "optional", limits: [{ limit: LIMITS.cartWrite }] }, async (ctx) => {
  const { qty } = await ctx.body(setQtySchema);
  return { cart: (await setPackQty(cartOwner(ctx), validate(uuid, ctx.params.packId), qty)).cart };
});

export const DELETE = route<{ packId: string }>({ auth: "optional", limits: [{ limit: LIMITS.cartWrite }] }, async (ctx) => ({
  cart: (await setPackQty(cartOwner(ctx), validate(uuid, ctx.params.packId), 0)).cart,
}));
