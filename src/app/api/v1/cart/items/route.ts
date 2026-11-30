import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { addItemSchema } from "@/server/validation";
import { addItem } from "@/server/services/cart";
import { cartOwner, rememberGuestCart } from "@/server/lib/route-helpers";
import { readTrackingContext } from "@/server/meta/tracking-context";
import { queueAddToCart } from "@/server/meta/capi/browser";
import { dispatchSoon } from "@/server/meta/capi/dispatch";
import { log } from "@/server/lib/logger";
import { EVENT_ID_HEADER } from "@/lib/tracking-shared";

export const POST = route({ auth: "optional", limits: [{ limit: LIMITS.cartWrite }] }, async (ctx) => {
  const { variantId, qty } = await ctx.body(addItemSchema);
  const { cart, newGuestToken } = await addItem(cartOwner(ctx), variantId, qty);
  rememberGuestCart(ctx, newGuestToken);
  // AddToCart for the Conversions API (consent-gated; never blocks the cart)
  const eventId = ctx.req.headers.get(EVENT_ID_HEADER);
  if (eventId) {
    const viewer = ctx.user ? { id: ctx.user.id, email: ctx.user.email } : null;
    const queued = await queueAddToCart(eventId, readTrackingContext(ctx), viewer, cart, variantId, qty).catch((err) => {
      log.error("capi_add_to_cart_failed", { err });
      return null;
    });
    dispatchSoon([queued]);
  }
  return { cart };
});
