import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { addPackSchema } from "@/server/validation";
import { addPack } from "@/server/services/cart";
import { cartOwner, rememberGuestCart } from "@/server/lib/route-helpers";

export const POST = route({ auth: "optional", limits: [{ limit: LIMITS.cartWrite }] }, async (ctx) => {
  const { packId, qty } = await ctx.body(addPackSchema);
  const { cart, newGuestToken } = await addPack(cartOwner(ctx), packId, qty);
  rememberGuestCart(ctx, newGuestToken);
  return { cart };
});
