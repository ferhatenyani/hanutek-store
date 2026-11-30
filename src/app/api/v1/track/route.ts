import { z } from "zod";
import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { cartOwner } from "@/server/lib/route-helpers";
import { log } from "@/server/lib/logger";
import { getCart } from "@/server/services/cart";
import { readTrackingContext } from "@/server/meta/tracking-context";
import { queueBeacon } from "@/server/meta/capi/browser";
import { dispatchSoon } from "@/server/meta/capi/dispatch";
import { BEACON_EVENTS, EVENT_ID_RE } from "@/lib/tracking-shared";

const beaconSchema = z.object({
  eventName: z.enum(BEACON_EVENTS),
  eventId: z.string().regex(EVENT_ID_RE, "invalid_id"),
  /** Page of the event (same-origin only; otherwise ignored). */
  url: z.string().max(500).optional(),
  productSlug: z.string().trim().max(120).regex(/^[a-z0-9-]+$/).optional(),
});

/**
 * Browser → Conversions API beacon for PageView / ViewContent / InitiateCheckout.
 * Always answers 204 (no information leak); queues only with marketing consent,
 * and derives every value from the database (client values are not accepted).
 */
export const POST = route({ auth: "optional", limits: [{ limit: LIMITS.track }], maxBody: 2048 }, async (ctx) => {
  const body = await ctx.body(beaconSchema);
  const tracking = readTrackingContext(ctx, body.url);
  if (tracking.consent) {
    const viewer = ctx.user ? { id: ctx.user.id, email: ctx.user.email } : null;
    const cart = body.eventName === "InitiateCheckout" ? await getCart(cartOwner(ctx)) : undefined;
    const queued = await queueBeacon(body.eventName, body.eventId, tracking, viewer, { productSlug: body.productSlug, cart }).catch((err) => {
      log.error("capi_beacon_failed", { err });
      return null;
    });
    dispatchSoon([queued]);
  }
  return new Response(null, { status: 204 });
});
