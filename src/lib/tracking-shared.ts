/**
 * Tracking contract shared by the storefront (browser) and the server.
 * No secrets, no server imports.
 *
 * Consent (Law 18-07): nothing is sent to Meta — neither by the Pixel nor by
 * the Conversions API — unless the visitor accepted marketing cookies.
 */

/** "granted" | "denied" — the visitor's choice (first-party cookie, 6 months). */
export const CONSENT_COOKIE = "hk_consent";
export const CONSENT_MAX_AGE = 60 * 60 * 24 * 182;

/** Campaign parameters of the landing (first-party cookie, 30 days). JSON, URI-encoded. */
export const ATTRIBUTION_COOKIE = "hk_attr";
export const ATTRIBUTION_MAX_AGE = 60 * 60 * 24 * 30;

/** Browser events forwarded to the Conversions API through /api/v1/track (Purchase / AddToCart go through their own routes). */
export const BEACON_EVENTS = ["PageView", "ViewContent", "InitiateCheckout"] as const;
export type BeaconEvent = (typeof BEACON_EVENTS)[number];

/** Event ids shared by the Pixel (eventID) and the Conversions API (event_id) for deduplication. */
export const EVENT_ID_RE = /^[A-Za-z0-9_.:-]{8,80}$/;

/** Deterministic id of the Purchase event of an order (Purchase = submitted COD order). */
export const purchaseEventId = (orderNumber: string) => `purchase:${orderNumber}`;

/** Header carrying the browser's event id on cart writes (AddToCart dedup). */
export const EVENT_ID_HEADER = "x-event-id";

export interface Touch {
  /** utm_source, utm_medium, utm_campaign, utm_content, utm_term */
  s?: string;
  m?: string;
  c?: string;
  co?: string;
  t?: string;
  /** landing path (no query) */
  lp?: string;
  /** referrer origin */
  ref?: string;
  /** epoch ms */
  at: number;
  /** fbclid — only stored after marketing consent */
  fbclid?: string;
}

export interface AttributionCookie {
  v: 1;
  first: Touch;
  last: Touch;
}

/**
 * Recommended Meta "URL parameters" for every ad (Ads Manager → Tracking):
 *   utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}
 * With these, backend orders can be attributed to a campaign / ad set / ad
 * deterministically (separately from Meta's own attribution).
 */
export const META_URL_PARAMETERS =
  "utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.id}}&utm_term={{adset.id}}&utm_content={{ad.id}}";
