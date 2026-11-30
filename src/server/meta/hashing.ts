import { createHash } from "node:crypto";

/*
 * Customer-information normalisation + SHA-256 for the Conversions API
 * (Meta "customer information parameters"): lowercase, trimmed, no
 * punctuation, UTF-8, then hex SHA-256. Values that normalise to an empty
 * string are omitted (never hashed as "").
 * client_ip_address, client_user_agent, fbp and fbc are NOT hashed (Meta requirement).
 */

const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");
const hashed = (normalised: string | null) => (normalised ? sha(normalised) : undefined);

export function normEmail(raw: string | null | undefined): string | null {
  const v = raw?.trim().toLowerCase() ?? "";
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v : null;
}

/**
 * Algerian numbers → E.164 digits without "+": "0550 12 34 56" → "213550123456".
 * Already-international numbers keep their country code.
 */
export function normPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0") && (d.length === 10 || d.length === 9)) d = `213${d.slice(1)}`;
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/** Names: lowercase, no punctuation / symbols / spaces; letters of any script kept (UTF-8). */
export function normName(raw: string | null | undefined): string | null {
  const v = (raw ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]/gu, "");
  return v || null;
}

/** City: lowercase, letters/digits only ("Alger Centre" → "algercentre"). */
export const normCity = normName;

export function normZip(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim().toLowerCase().replace(/\s/g, "");
  return /^[a-z0-9-]{3,10}$/.test(v) ? v : null;
}

/** "Yacine Benali Ould" → { fn: "yacine", ln: "benaliould" } */
export function splitName(full: string | null | undefined): { fn: string | null; ln: string | null } {
  const parts = (full ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { fn: null, ln: null };
  return { fn: normName(parts[0]), ln: parts.length > 1 ? normName(parts.slice(1).join(" ")) : null };
}

export type MatchKey = "em" | "ph" | "fn" | "ln" | "ct" | "zp" | "country" | "external_id";
export const MATCH_KEYS: readonly MatchKey[] = ["em", "ph", "fn", "ln", "ct", "zp", "country", "external_id"];

export interface CustomerInfo {
  email?: string | null;
  phone?: string | null;
  fullName?: string | null;
  city?: string | null;
  zip?: string | null;
  /** Our user id (logged in) — hashed as external_id. */
  userId?: string | null;
}

export interface TechnicalInfo {
  ip?: string | null;
  userAgent?: string | null;
  fbp?: string | null;
  fbc?: string | null;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const IPV6 = /^[0-9a-f:]{2,39}$/i;
export const FBP_RE = /^fb\.\d\.\d{10,16}\.\d{1,20}$/;
export const FBC_RE = /^fb\.\d\.\d{10,16}\.[A-Za-z0-9_-]{8,500}$/;

/** Meta user_data object. Only allowed keys are included; empty values are dropped. */
export function buildUserData(c: CustomerInfo, t: TechnicalInfo, keys: readonly MatchKey[] = MATCH_KEYS) {
  const allow = new Set(keys);
  const { fn, ln } = splitName(c.fullName);
  const phone = normPhone(c.phone);
  const ud: Record<string, string | string[]> = {};
  const put = (k: MatchKey, v: string | undefined) => {
    if (v && allow.has(k)) ud[k] = [v];
  };
  put("em", hashed(normEmail(c.email)));
  put("ph", hashed(phone));
  put("fn", hashed(fn));
  put("ln", hashed(ln));
  put("ct", hashed(normCity(c.city)));
  put("zp", hashed(normZip(c.zip)));
  if (c.email || c.phone || c.city) put("country", sha("dz"));
  put("external_id", hashed(c.userId ? `u:${c.userId}` : phone ? `ph:${phone}` : null));
  if (t.ip && (IPV4.test(t.ip) || (t.ip.includes(":") && IPV6.test(t.ip)))) ud.client_ip_address = t.ip;
  if (t.userAgent) ud.client_user_agent = t.userAgent.slice(0, 500);
  if (t.fbp && FBP_RE.test(t.fbp)) ud.fbp = t.fbp;
  if (t.fbc && FBC_RE.test(t.fbc)) ud.fbc = t.fbc;
  return ud;
}
