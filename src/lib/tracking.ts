"use client";

import {
  ATTRIBUTION_COOKIE,
  ATTRIBUTION_MAX_AGE,
  CONSENT_COOKIE,
  CONSENT_MAX_AGE,
  type AttributionCookie,
  type BeaconEvent,
  type Touch,
} from "./tracking-shared";
import type { CartDTO } from "./api-types";

/*
 * Browser side of Meta tracking (Pixel + Conversions API beacons).
 *
 *  - NOTHING is sent to Meta (Pixel) or forwarded to our CAPI endpoint
 *    unless the visitor accepted marketing cookies (Law 18-07).
 *  - Each event gets one id shared by the Pixel (eventID) and the server
 *    (event_id) so Meta keeps a single copy.
 *  - Campaign parameters (utm_*) are kept in a first-party cookie; the click
 *    id (fbclid) is kept only after consent (before that: this tab only).
 */

type Fbq = ((...args: unknown[]) => void) & { queue?: unknown[]; loaded?: boolean; version?: string; callMethod?: (...a: unknown[]) => void; push?: unknown };
declare global {
  interface Window {
    fbq?: Fbq;
    _fbq?: Fbq;
  }
}

export const CONSENT_EVENT = "hanutek:consent";
export const CONSENT_OPEN_EVENT = "hanutek:consent-open";

// ------------------------------------------------------------ cookies

function readCookie(name: string): string | null {
  if (typeof document === "undefined") return null;
  const hit = document.cookie.split("; ").find((c) => c.startsWith(`${name}=`));
  if (!hit) return null;
  try {
    return decodeURIComponent(hit.slice(name.length + 1));
  } catch {
    return null;
  }
}
function writeCookie(name: string, value: string, maxAge: number) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}
function deleteCookie(name: string) {
  document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax`;
  // Meta's cookies are set on the registrable domain
  const host = location.hostname.split(".").slice(-2).join(".");
  if (host.includes(".")) document.cookie = `${name}=; Path=/; Max-Age=0; Domain=.${host}; SameSite=Lax`;
}

// ------------------------------------------------------------ consent

export type Consent = "granted" | "denied" | null;

export function getConsent(): Consent {
  const v = readCookie(CONSENT_COOKIE);
  return v === "granted" || v === "denied" ? v : null;
}

export function setConsent(value: "granted" | "denied") {
  writeCookie(CONSENT_COOKIE, value, CONSENT_MAX_AGE);
  if (value === "granted") {
    adoptPendingClickId();
    window.fbq?.("consent", "grant");
  } else {
    window.fbq?.("consent", "revoke");
    // forget identifiers collected with a previous consent
    deleteCookie("_fbp");
    deleteCookie("_fbc");
    const a = readAttribution();
    if (a) writeAttribution({ ...a, first: { ...a.first, fbclid: undefined }, last: { ...a.last, fbclid: undefined } });
    sessionStorage.removeItem(PENDING_FBCLID);
  }
  window.dispatchEvent(new Event(CONSENT_EVENT));
}

export function subscribeConsent(cb: () => void) {
  window.addEventListener(CONSENT_EVENT, cb);
  return () => window.removeEventListener(CONSENT_EVENT, cb);
}

// ------------------------------------------------------------ attribution

const PENDING_FBCLID = "hk_pending_fbclid";
const clip = (v: string | null, n = 150) => (v ? v.trim().slice(0, n) || undefined : undefined);

function readAttribution(): AttributionCookie | null {
  const raw = readCookie(ATTRIBUTION_COOKIE);
  if (!raw) return null;
  try {
    const a = JSON.parse(raw) as AttributionCookie;
    return a?.v === 1 && a.first && a.last ? a : null;
  } catch {
    return null;
  }
}
function writeAttribution(a: AttributionCookie) {
  writeCookie(ATTRIBUTION_COOKIE, JSON.stringify(a), ATTRIBUTION_MAX_AGE);
}

/** Records the campaign parameters of the current landing (first + last touch). */
export function captureAttribution(href = location.href, referrer = document.referrer) {
  const url = new URL(href);
  const q = url.searchParams;
  const fbclid = q.get("fbclid");
  const hasUtm = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"].some((k) => q.has(k));
  if (!hasUtm && !fbclid) return;
  let ref: string | undefined;
  try {
    ref = referrer ? new URL(referrer).origin : undefined;
    if (ref === location.origin) ref = undefined;
  } catch {
    ref = undefined;
  }
  const consent = getConsent() === "granted";
  const validClick = fbclid && /^[A-Za-z0-9_-]{8,500}$/.test(fbclid) ? fbclid : undefined;
  const touch: Touch = {
    s: clip(q.get("utm_source")),
    m: clip(q.get("utm_medium")),
    c: clip(q.get("utm_campaign")),
    co: clip(q.get("utm_content")),
    t: clip(q.get("utm_term")),
    lp: url.pathname.slice(0, 300),
    ref,
    at: Date.now(),
    ...(consent && validClick ? { fbclid: validClick } : {}),
  };
  if (!consent && validClick) sessionStorage.setItem(PENDING_FBCLID, JSON.stringify({ fbclid: validClick, at: touch.at }));
  const prev = readAttribution();
  writeAttribution({ v: 1, first: prev?.first ?? touch, last: touch });
}

function adoptPendingClickId() {
  const raw = sessionStorage.getItem(PENDING_FBCLID);
  if (!raw) return;
  sessionStorage.removeItem(PENDING_FBCLID);
  try {
    const p = JSON.parse(raw) as { fbclid: string; at: number };
    const a = readAttribution();
    if (a) writeAttribution({ ...a, last: { ...a.last, fbclid: p.fbclid, at: a.last.at || p.at } });
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------ events

let config: { pixelId: string | null; capi: boolean } = { pixelId: null, capi: false };
/** Set by <MetaTracking/> from the session features. */
export function configureTracking(next: { pixelId: string | null; capi: boolean }) {
  config = next;
}
export const trackingConfigured = () => Boolean(config.pixelId || config.capi);
/** True only when tracking is configured AND the visitor consented. */
export const trackingActive = () => trackingConfigured() && getConsent() === "granted";

export const newEventId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`);

function pixel(name: string, data: Record<string, unknown> | undefined, eventId: string) {
  if (!config.pixelId || getConsent() !== "granted") return;
  window.fbq?.("track", name, data ?? {}, { eventID: eventId });
}

/** Server copy (Conversions API) — values are re-derived server-side; only ids are sent. */
function beacon(name: BeaconEvent, eventId: string, extra: { productSlug?: string } = {}) {
  if (!config.capi || getConsent() !== "granted") return;
  void fetch("/api/v1/track", {
    method: "POST",
    keepalive: true,
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ eventName: name, eventId, url: location.href.split("#")[0], ...extra }),
  }).catch(() => undefined);
}

export function trackPageView() {
  if (!trackingActive()) return;
  const id = newEventId();
  pixel("PageView", undefined, id);
  beacon("PageView", id);
}

export function trackViewContent(p: { slug: string; price: number }) {
  if (!trackingActive()) return;
  const id = newEventId();
  pixel("ViewContent", { content_ids: [p.slug], content_type: "product", value: p.price, currency: "DZD" }, id);
  beacon("ViewContent", id, { productSlug: p.slug });
}

export function trackInitiateCheckout(cart: CartDTO) {
  if (!trackingActive() || (cart.lines.length === 0 && cart.packs.length === 0)) return;
  const id = newEventId();
  pixel(
    "InitiateCheckout",
    { content_ids: [...new Set([...cart.lines.map((l) => l.slug), ...cart.packs.flatMap((p) => p.items.map((i) => i.slug))])], content_type: "product", value: Math.max(0, cart.subtotal - cart.discount), currency: "DZD", num_items: cart.count },
    id,
  );
  beacon("InitiateCheckout", id);
}

/** AddToCart: the id is generated before the cart write and sent in the x-event-id header (server copy). */
export function addToCartEventId(): string | null {
  return trackingActive() ? newEventId() : null;
}
export function trackAddToCartPixel(eventId: string | null, cart: CartDTO, variantId: string, qty: number) {
  if (!eventId) return;
  const line = cart.lines.find((l) => l.variantId === variantId);
  if (!line) return;
  pixel("AddToCart", { content_ids: [line.slug], content_type: "product", value: line.unitPrice * qty, currency: "DZD" }, eventId);
}

/** Purchase = submitted COD order. Same id as the server event (purchase:<order number>). */
export function trackPurchasePixel(eventId: string, order: { number: string; subtotal: number; discount: number; items: { slug: string; qty: number }[] }) {
  pixel(
    "Purchase",
    {
      content_ids: [...new Set(order.items.map((i) => i.slug))],
      content_type: "product",
      value: Math.max(0, order.subtotal - order.discount),
      currency: "DZD",
      num_items: order.items.reduce((s, i) => s + i.qty, 0),
    },
    eventId,
  );
}

// ------------------------------------------------------------ Pixel bootstrap

/** Installs the standard fbq queue stub (the script itself is loaded by next/script). */
export function installFbqStub() {
  if (window.fbq) return;
  const n: Fbq = function (...args: unknown[]) {
    if (n.callMethod) n.callMethod(...args);
    else n.queue!.push(args);
  } as Fbq;
  n.push = n;
  n.loaded = true;
  n.version = "2.0";
  n.queue = [];
  window.fbq = n;
  window._fbq = n;
}
