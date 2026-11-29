import "server-only";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "../../db/client";
import { orderItems, orders } from "../../db/schema";
import { capiEvents, orderAttributions } from "../../db/schema-meta";
import { getSettings, type MetaSettings } from "../../integrations/store";
import { log } from "../../lib/logger";
import { purchaseEventId } from "@/lib/tracking-shared";
import { buildUserData } from "../hashing";
import { metaIdsFrom, type TrackingContext } from "../tracking-context";

/*
 * Conversions API outbox. Events are written to `capi_events` (in the same
 * transaction as the business action when there is one) and delivered by the
 * dispatcher (after() + cron retries).
 *
 *  - Purchase = SUBMITTED COD order. Written inside placeOrder on first
 *    creation only; unique(order_id, event_name) makes a second Purchase for
 *    the same order impossible (idempotent replays never reach this code).
 *  - Later COD status changes never produce a Purchase. Optional custom
 *    lifecycle events (OrderDelivered / OrderReturned) are off by default.
 *  - Without marketing consent nothing is sent; a Purchase leaves a payload-less
 *    "skipped_no_consent" row so diagnostics can show the consent rate.
 */

export type CapiEventName = "PageView" | "ViewContent" | "AddToCart" | "InitiateCheckout" | "Purchase" | "OrderDelivered" | "OrderReturned";

export interface CapiConfig {
  pixelId: string;
  settings: MetaSettings;
}

/** CAPI is "on" only when enabled AND a pixel / dataset id is configured. */
export async function capiConfig(d?: DbOrTx): Promise<CapiConfig | null> {
  const { config } = await getSettings("meta", d);
  if (!config.capiEnabled || !config.pixelId) return null;
  return { pixelId: config.pixelId, settings: config };
}

export interface ServerEvent {
  event_name: CapiEventName;
  event_time: number;
  event_id: string;
  action_source: "website" | "system_generated";
  event_source_url?: string;
  user_data: Record<string, string | string[]>;
  custom_data?: Record<string, unknown>;
}

export async function enqueue(d: DbOrTx, cfg: CapiConfig, ev: ServerEvent, orderId?: string | null) {
  const [row] = await d
    .insert(capiEvents)
    .values({
      eventId: ev.event_id,
      eventName: ev.event_name,
      orderId: orderId ?? null,
      eventTime: new Date(ev.event_time * 1000),
      payload: ev as never,
      testEventCode: cfg.settings.testEventCode || null,
    })
    .onConflictDoNothing()
    .returning({ id: capiEvents.id });
  return row?.id ?? null;
}

const nowSec = (at = Date.now()) => Math.floor(at / 1000);

/**
 * Called INSIDE the placeOrder transaction, after the order and its lines are
 * written: stores the backend attribution and queues the Purchase event.
 * Never throws for tracking reasons — a checkout must not fail because of analytics.
 */
export async function recordOrderTracking(tx: DbOrTx, orderId: string, tracking: TrackingContext | undefined, userId: string | null) {
  if (!tracking) return null;
  return inSavepoint(tx, "capi_purchase_enqueue_failed", { orderId }, (sp) => writeOrderTracking(sp, orderId, tracking, userId));
}

/**
 * Runs tracking writes in a SAVEPOINT: a failure rolls back only the tracking
 * rows (a failed statement would otherwise abort the whole business
 * transaction) and is logged — the checkout / status change still succeeds.
 */
export async function inSavepoint<T>(tx: DbOrTx, logKey: string, fields: Record<string, unknown>, fn: (sp: DbOrTx) => Promise<T>): Promise<T | null> {
  try {
    return await tx.transaction((sp) => fn(sp));
  } catch (err) {
    log.error(logKey, { ...fields, err });
    return null;
  }
}

async function writeOrderTracking(tx: DbOrTx, orderId: string, tracking: TrackingContext, userId: string | null) {
  const [o] = await tx.select().from(orders).where(eq(orders.id, orderId));
  if (!o) return null;
  const a = tracking.attribution;
  await tx
    .insert(orderAttributions)
    .values({
      orderId,
      utmSource: a?.last.s ?? null,
      utmMedium: a?.last.m ?? null,
      utmCampaign: a?.last.c ?? null,
      utmContent: a?.last.co ?? null,
      utmTerm: a?.last.t ?? null,
      fbclid: tracking.consent ? (a?.last.fbclid ?? a?.first.fbclid ?? null) : null,
      fbc: tracking.fbc,
      fbp: tracking.fbp,
      landingPath: a?.first.lp ?? null,
      referrer: a?.first.ref ?? null,
      firstTouchAt: a ? new Date(a.first.at) : null,
      lastTouchAt: a ? new Date(a.last.at) : null,
      consentMarketing: tracking.consent,
      ...metaIdsFrom(a),
    })
    .onConflictDoNothing();

  const cfg = await capiConfig(tx);
  if (!cfg) return null;
  const eventId = purchaseEventId(o.number);
  if (!tracking.consent) {
    await tx
      .insert(capiEvents)
      .values({ eventId, eventName: "Purchase", orderId, eventTime: o.placedAt, payload: {}, status: "skipped_no_consent" })
      .onConflictDoNothing();
    return eventId;
  }
  const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const ev: ServerEvent = {
    event_name: "Purchase",
    event_time: nowSec(o.placedAt.getTime()),
    event_id: eventId,
    action_source: "website",
    ...(tracking.sourceUrl ? { event_source_url: tracking.sourceUrl } : {}),
    user_data: buildUserData(
      { email: o.contactEmail, phone: o.contactPhone, fullName: o.contactName, city: o.shipCommune, zip: o.shipPostalCode, userId },
      { ip: tracking.ip, userAgent: tracking.userAgent, fbp: tracking.fbp, fbc: tracking.fbc },
      cfg.settings.matchKeys,
    ),
    custom_data: purchaseCustomData(o, items),
  };
  await enqueue(tx, cfg, ev, orderId);
  return eventId;
}

/**
 * value = product amount (subtotal − discount), in DZD. The customer shipping
 * fee is retained by the courier and is not our revenue (see the progress file
 * §0.0-4). This is the SUBMITTED value, never delivered revenue.
 */
export function purchaseCustomData(o: { number: string; subtotal: number; discount: number }, items: { productSlug: string; qty: number; unitPrice: number }[]) {
  return {
    currency: "DZD",
    value: Math.max(0, o.subtotal - o.discount),
    order_id: o.number,
    content_type: "product",
    content_ids: [...new Set(items.map((i) => i.productSlug))],
    contents: items.map((i) => ({ id: i.productSlug, quantity: i.qty, item_price: i.unitPrice })),
    num_items: items.reduce((s, i) => s + i.qty, 0),
  };
}

/**
 * Optional custom events after a COD status change. Off by default
 * (settings.lifecycleEvents); only for orders placed with consent; one per
 * (order, event) by the same unique constraint; never named Purchase.
 */
export async function recordLifecycleEvent(tx: DbOrTx, orderId: string, to: string) {
  const name: CapiEventName | null = to === "delivered" ? "OrderDelivered" : to === "returned" ? "OrderReturned" : null;
  if (!name) return null;
  return inSavepoint(tx, "capi_lifecycle_enqueue_failed", { orderId, to }, async (tx) => {
    const cfg = await capiConfig(tx);
    if (!cfg || !cfg.settings.lifecycleEvents) return null;
    const [attr] = await tx.select().from(orderAttributions).where(eq(orderAttributions.orderId, orderId));
    if (!attr?.consentMarketing) return null;
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId));
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, orderId));
    return enqueue(
      tx,
      cfg,
      {
        event_name: name,
        event_time: nowSec(),
        event_id: `${name}:${o.number}`,
        action_source: "system_generated",
        user_data: buildUserData(
          { email: o.contactEmail, phone: o.contactPhone, fullName: o.contactName, city: o.shipCommune, zip: o.shipPostalCode, userId: o.userId },
          { fbp: attr.fbp, fbc: attr.fbc },
          cfg.settings.matchKeys,
        ),
        custom_data: purchaseCustomData(o, items),
      },
      orderId,
    );
  });
}
