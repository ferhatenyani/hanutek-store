import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "../../db/client";
import { productVariants, products } from "../../db/schema";
import type { CartDTO } from "@/lib/api-types";
import { EVENT_ID_RE, type BeaconEvent } from "@/lib/tracking-shared";
import { buildUserData } from "../hashing";
import type { TrackingContext } from "../tracking-context";
import { capiConfig, enqueue, type ServerEvent } from "./outbox";

/*
 * Server copies of browser events (same event_id as the Pixel's eventID, so
 * Meta keeps one). Values and content ids are ALWAYS derived from our database,
 * never from what the browser sends. Nothing is queued without consent.
 */

interface Viewer {
  id: string;
  email: string;
}

async function queue(name: ServerEvent["event_name"], eventId: string | null, tracking: TrackingContext, viewer: Viewer | null, customData?: Record<string, unknown>) {
  if (!eventId || !EVENT_ID_RE.test(eventId) || !tracking.consent) return null;
  const cfg = await capiConfig();
  if (!cfg) return null;
  const db = await getDb();
  return enqueue(db, cfg, {
    event_name: name,
    event_time: Math.floor(Date.now() / 1000),
    event_id: eventId,
    action_source: "website",
    ...(tracking.sourceUrl ? { event_source_url: tracking.sourceUrl } : {}),
    user_data: buildUserData(
      { email: viewer?.email ?? null, userId: viewer?.id ?? null },
      { ip: tracking.ip, userAgent: tracking.userAgent, fbp: tracking.fbp, fbc: tracking.fbc },
      cfg.settings.matchKeys,
    ),
    ...(customData ? { custom_data: customData } : {}),
  }).then((id) => (id ? eventId : null));
}

/** AddToCart: value = unit price (from the cart the server just computed) × quantity added. */
export function queueAddToCart(eventId: string | null, tracking: TrackingContext, viewer: Viewer | null, cart: CartDTO, variantId: string, qtyAdded: number) {
  const line = cart.lines.find((l) => l.variantId === variantId);
  if (!line) return Promise.resolve(null);
  return queue("AddToCart", eventId, tracking, viewer, {
    currency: "DZD",
    value: line.unitPrice * qtyAdded,
    content_type: "product",
    content_ids: [line.slug],
    contents: [{ id: line.slug, quantity: qtyAdded, item_price: line.unitPrice }],
  });
}

/** PageView / ViewContent / InitiateCheckout from the /api/v1/track beacon. */
export async function queueBeacon(name: BeaconEvent, eventId: string, tracking: TrackingContext, viewer: Viewer | null, input: { productSlug?: string; cart?: CartDTO }) {
  if (name === "PageView") return queue("PageView", eventId, tracking, viewer);
  if (name === "ViewContent") {
    if (!input.productSlug) return null;
    const db = await getDb();
    const [p] = await db
      .select({ slug: products.slug, price: productVariants.price })
      .from(products)
      .innerJoin(productVariants, eq(productVariants.productId, products.id))
      .where(and(eq(products.slug, input.productSlug), eq(products.status, "active"), eq(productVariants.isActive, true)))
      .orderBy(productVariants.position)
      .limit(1);
    if (!p) return null;
    return queue("ViewContent", eventId, tracking, viewer, { currency: "DZD", value: p.price, content_type: "product", content_ids: [p.slug] });
  }
  const cart = input.cart;
  if (!cart || (cart.lines.length === 0 && cart.packs.length === 0)) return null;
  // packs are reported as their component products (the order stores them as plain variant lines)
  const packParts = cart.packs.flatMap((p) => p.items.map((i) => ({ id: i.slug, quantity: i.qty * p.qty, item_price: 0 })));
  return queue("InitiateCheckout", eventId, tracking, viewer, {
    currency: "DZD",
    value: Math.max(0, cart.subtotal - cart.discount),
    content_type: "product",
    content_ids: [...new Set([...cart.lines.map((l) => l.slug), ...packParts.map((x) => x.id)])],
    contents: [...cart.lines.map((l) => ({ id: l.slug, quantity: l.qty, item_price: l.unitPrice })), ...packParts],
    num_items: cart.lines.reduce((s, l) => s + l.qty, 0) + packParts.reduce((s, x) => s + x.quantity, 0),
  });
}
