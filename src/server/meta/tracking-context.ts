import "server-only";
import { z } from "zod";
import type { Ctx } from "../lib/http";
import { ATTRIBUTION_COOKIE, CONSENT_COOKIE, type AttributionCookie } from "@/lib/tracking-shared";
import { FBC_RE, FBP_RE } from "./hashing";

/*
 * Everything the tracking code may know about a request, read ONLY from the
 * request itself (cookies, headers). Identifiers (fbp, fbc, fbclid, IP, UA)
 * are exposed only when the visitor granted marketing consent.
 */

const param = z.string().trim().max(150).regex(/^[\p{L}\p{N} ._:/+{}|-]*$/u).optional();
const touch = z.object({
  s: param,
  m: param,
  c: param,
  co: param,
  t: param,
  lp: z.string().max(300).regex(/^\/[^\s?#]*$/).optional(),
  ref: z.string().max(200).regex(/^https?:\/\/[^\s/]+$/).optional(),
  at: z.number().int().positive(),
  fbclid: z.string().regex(/^[A-Za-z0-9_-]{8,500}$/).optional(),
});
const attributionSchema = z.object({ v: z.literal(1), first: touch, last: touch });

export function parseAttribution(raw: string | undefined | null): AttributionCookie | null {
  if (!raw || raw.length > 3000) return null;
  try {
    const r = attributionSchema.safeParse(JSON.parse(raw));
    return r.success ? (r.data as AttributionCookie) : null;
  } catch {
    return null;
  }
}

export interface TrackingContext {
  consent: boolean;
  attribution: AttributionCookie | null;
  fbp: string | null;
  fbc: string | null;
  ip: string | null;
  userAgent: string | null;
  /** Page the event happened on (same-origin Referer only). */
  sourceUrl: string | null;
}

/** fbc built from a stored fbclid when the _fbc cookie is absent: fb.1.<ms>.<fbclid> (Meta format). */
export function fbcFromClick(a: AttributionCookie | null): string | null {
  const t = a?.last.fbclid ? a.last : a?.first.fbclid ? a.first : null;
  return t?.fbclid ? `fb.1.${t.at}.${t.fbclid}` : null;
}

export function readTrackingContext(ctx: Ctx<Record<string, string>>, sourceUrl?: string | null): TrackingContext {
  const consent = ctx.cookie(CONSENT_COOKIE) === "granted";
  const attribution = parseAttribution(ctx.cookie(ATTRIBUTION_COOKIE));
  const sameOrigin = (u: string | null | undefined) => {
    if (!u) return null;
    try {
      const url = new URL(u);
      return url.origin === ctx.url.origin ? `${url.origin}${url.pathname}` : null;
    } catch {
      return null;
    }
  };
  const fbp = ctx.cookie("_fbp") ?? null;
  const fbc = ctx.cookie("_fbc") ?? null;
  return {
    consent,
    // campaign parameters are not personal data; click ids are dropped without consent
    attribution: attribution && !consent ? { ...attribution, first: { ...attribution.first, fbclid: undefined }, last: { ...attribution.last, fbclid: undefined } } : attribution,
    fbp: consent && fbp && FBP_RE.test(fbp) ? fbp : null,
    fbc: consent ? (fbc && FBC_RE.test(fbc) ? fbc : fbcFromClick(attribution)) : null,
    ip: consent && ctx.ip !== "local" ? ctx.ip : null,
    userAgent: consent ? ctx.userAgent || null : null,
    sourceUrl: sameOrigin(sourceUrl ?? ctx.req.headers.get("referer")),
  };
}

/** Numeric Meta ids from the recommended URL parameters (utm_campaign / utm_term / utm_content). */
export function metaIdsFrom(a: AttributionCookie | null) {
  const t = a?.last ?? null;
  const id = (v: string | undefined) => (v && /^\d{6,25}$/.test(v) ? v : null);
  const fromMeta = Boolean(t?.s && /^(facebook|fb|instagram|ig|meta)$/i.test(t.s));
  return {
    metaCampaignId: fromMeta ? id(t?.c) : null,
    metaAdsetId: fromMeta ? id(t?.t) : null,
    metaAdId: fromMeta ? id(t?.co) : null,
  };
}
