import "server-only";
import { asc, desc, eq } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { adAccountCurrencyHistory, fxRates, metaAdAccounts } from "../db/schema-meta";
import { AppError } from "../lib/errors";
import { audit, type AuditActor } from "../services/audit";

/*
 * Ad-account currency and MANUAL exchange rates, per ad account
 * (owner decision 2026-11-29). Never fetched, never hard-coded, never
 * borrowed from another account, never extrapolated before the first rate.
 * A missing rate yields `null` + an explicit "incomplete" status.
 */

/** ISO 4217 codes known to the runtime (no hand-written list). */
export function isCurrencyCode(code: string): boolean {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  try {
    return (Intl as unknown as { supportedValuesOf?: (k: string) => string[] }).supportedValuesOf?.("currency").includes(code) ?? true;
  } catch {
    return true;
  }
}

/** "act_123…" — the Meta ad account id format. */
export const AD_ACCOUNT_ID = /^act_\d{5,20}$/;

export async function createAdAccount(d: DbOrTx, input: { metaAccountId: string; name: string }, actor: AuditActor) {
  const [dup] = await d.select({ id: metaAdAccounts.id }).from(metaAdAccounts).where(eq(metaAdAccounts.metaAccountId, input.metaAccountId));
  if (dup) throw new AppError("CONFLICT", "Ad account already registered");
  const [row] = await d.insert(metaAdAccounts).values({ ...input, createdBy: actor.id }).returning();
  await audit(d, actor, "ad_account.create", { type: "ad_account", id: input.metaAccountId }, { after: input });
  return row;
}

/** Sets the account currency from a date (audited, append-only history). */
export async function setAccountCurrency(d: DbOrTx, adAccountId: string, input: { currency: string; effectiveFrom: string; note?: string | null }, actor: AuditActor) {
  if (!isCurrencyCode(input.currency)) throw new AppError("VALIDATION", "Invalid currency", { fields: { currency: "invalid_currency" } });
  const [acc] = await d.select().from(metaAdAccounts).where(eq(metaAdAccounts.id, adAccountId)).for("update");
  if (!acc) throw new AppError("NOT_FOUND", "Ad account not found");
  await d.insert(adAccountCurrencyHistory).values({ adAccountId, currency: input.currency, effectiveFrom: input.effectiveFrom, note: input.note ?? null, createdBy: actor.id });
  const history = await currencyHistory(d, adAccountId);
  const current = currencyOn(history, todayIso()) ?? input.currency;
  await d.update(metaAdAccounts).set({ configuredCurrency: current }).where(eq(metaAdAccounts.id, adAccountId));
  await audit(d, actor, "ad_account.currency", { type: "ad_account", id: acc.metaAccountId }, { before: { currency: acc.configuredCurrency }, after: input });
  return { currency: current };
}

export const todayIso = (now = new Date()) => new Date(now.getTime() + 3600_000).toISOString().slice(0, 10); // Africa/Algiers (UTC+1, no DST)

export type CurrencyPeriod = { currency: string; effectiveFrom: string; createdAt: Date };

export async function currencyHistory(d: DbOrTx, adAccountId: string): Promise<CurrencyPeriod[]> {
  return d
    .select({ currency: adAccountCurrencyHistory.currency, effectiveFrom: adAccountCurrencyHistory.effectiveFrom, createdAt: adAccountCurrencyHistory.createdAt })
    .from(adAccountCurrencyHistory)
    .where(eq(adAccountCurrencyHistory.adAccountId, adAccountId))
    .orderBy(asc(adAccountCurrencyHistory.effectiveFrom), asc(adAccountCurrencyHistory.createdAt));
}

/** PURE: currency in force on `day` (latest effective_from ≤ day; latest entry wins on the same date). */
export function currencyOn(history: CurrencyPeriod[], day: string): string | null {
  let pick: CurrencyPeriod | null = null;
  for (const h of history) if (h.effectiveFrom <= day && (!pick || h.effectiveFrom > pick.effectiveFrom || (h.effectiveFrom === pick.effectiveFrom && h.createdAt >= pick.createdAt))) pick = h;
  return pick?.currency ?? null;
}

export interface FxInput {
  currency: string;
  /** decimal string or number: "1 <currency> = rateDzd DZD" */
  rateDzd: string;
  effectiveFrom: string;
  note?: string | null;
}

function checkRate(rate: string) {
  if (!/^\d{1,12}(\.\d{1,6})?$/.test(rate) || Number(rate) <= 0) throw new AppError("VALIDATION", "Invalid rate", { fields: { rateDzd: "invalid_rate" } });
}

export async function addFxRate(d: DbOrTx, adAccountId: string, input: FxInput, actor: AuditActor) {
  checkRate(input.rateDzd);
  const [acc] = await d.select().from(metaAdAccounts).where(eq(metaAdAccounts.id, adAccountId));
  if (!acc) throw new AppError("NOT_FOUND", "Ad account not found");
  const history = await currencyHistory(d, adAccountId);
  const inForce = currencyOn(history, input.effectiveFrom);
  if (!inForce) throw new AppError("CONFLICT", "Currency is not configured for this ad account");
  if (inForce !== input.currency) throw new AppError("CONFLICT", "Currency does not match the ad account currency");
  const [row] = await d.insert(fxRates).values({ adAccountId, ...input, note: input.note ?? null, createdBy: actor.id }).returning();
  await audit(d, actor, "fx_rate.create", { type: "fx_rate", id: row.id }, { after: { account: acc.metaAccountId, ...input } });
  return row;
}

/** A correction never edits the original: it supersedes it (once; corrections chain). */
export async function correctFxRate(d: DbOrTx, rateId: string, input: { rateDzd: string; effectiveFrom?: string; note: string }, actor: AuditActor) {
  checkRate(input.rateDzd);
  const [orig] = await d.select().from(fxRates).where(eq(fxRates.id, rateId)).for("update");
  if (!orig) throw new AppError("NOT_FOUND", "Exchange rate not found");
  const [already] = await d.select({ id: fxRates.id }).from(fxRates).where(eq(fxRates.supersedesId, rateId));
  if (already) throw new AppError("CONFLICT", "This exchange rate was already corrected");
  const [row] = await d
    .insert(fxRates)
    .values({ adAccountId: orig.adAccountId, currency: orig.currency, rateDzd: input.rateDzd, effectiveFrom: input.effectiveFrom ?? orig.effectiveFrom, note: input.note, supersedesId: orig.id, createdBy: actor.id })
    .returning();
  await audit(d, actor, "fx_rate.correct", { type: "fx_rate", id: orig.id }, { before: { rateDzd: orig.rateDzd, effectiveFrom: orig.effectiveFrom }, after: { id: row.id, rateDzd: row.rateDzd, effectiveFrom: row.effectiveFrom } });
  return row;
}

export async function listFxRates(d: DbOrTx, adAccountId: string) {
  return d.select().from(fxRates).where(eq(fxRates.adAccountId, adAccountId)).orderBy(desc(fxRates.effectiveFrom), desc(fxRates.createdAt));
}

// ------------------------------------------------------------ PURE resolution

export type FxRow = Pick<typeof fxRates.$inferSelect, "id" | "adAccountId" | "currency" | "rateDzd" | "effectiveFrom" | "supersedesId" | "createdAt">;

/** Rate in force for (account, currency, day): latest non-superseded row with effective_from ≤ day. */
export function resolveFxRate(rows: FxRow[], adAccountId: string, currency: string, day: string): FxRow | null {
  const superseded = new Set(rows.map((r) => r.supersedesId).filter(Boolean));
  let pick: FxRow | null = null;
  for (const r of rows) {
    if (r.adAccountId !== adAccountId || r.currency !== currency || superseded.has(r.id) || r.effectiveFrom > day) continue;
    if (!pick || r.effectiveFrom > pick.effectiveFrom || (r.effectiveFrom === pick.effectiveFrom && r.createdAt > pick.createdAt)) pick = r;
  }
  return pick;
}

export type Conversion =
  | { status: "converted"; dzd: number; rate: string; rateId: string; rateEffectiveFrom: string; currency: string }
  | { status: "missing_currency"; dzd: null; currency: null }
  | { status: "missing_rate"; dzd: null; currency: string };

/**
 * Converts an ad-account-currency amount (decimal string) for one day to
 * integer DZD (rounded half away from zero). Never guesses: missing currency
 * or rate → dzd = null with the reason, so the caller marks totals "Incomplet".
 */
export function convertSpend(amountAcct: string, day: string, adAccountId: string, history: CurrencyPeriod[], rows: FxRow[]): Conversion {
  const currency = currencyOn(history, day);
  if (!currency) return { status: "missing_currency", dzd: null, currency: null };
  const r = resolveFxRate(rows, adAccountId, currency, day);
  if (!r) return { status: "missing_rate", dzd: null, currency };
  return { status: "converted", dzd: mulDecimalsToInt(amountAcct, r.rateDzd), rate: r.rateDzd, rateId: r.id, rateEffectiveFrom: r.effectiveFrom, currency };
}

function toScaled(s: string): { n: bigint; scale: number } {
  const m = /^(-)?(\d+)(?:\.(\d+))?$/.exec(String(s).trim());
  if (!m) throw new AppError("VALIDATION", "Invalid decimal", { fields: { amount: "invalid_amount" } });
  const frac = m[3] ?? "";
  return { n: BigInt(`${m[1] ?? ""}${m[2]}${frac}`), scale: frac.length };
}

/** EXACT a × b rounded to an integer, half away from zero (no floating point). */
export function mulDecimalsToInt(a: string, b: string): number {
  const x = toScaled(a);
  const y = toScaled(b);
  const p = x.n * y.n;
  const ZERO = BigInt(0);
  const div = BigInt(10) ** BigInt(x.scale + y.scale);
  const neg = p < ZERO;
  const abs = neg ? -p : p;
  let q = abs / div;
  if ((abs % div) * BigInt(2) >= div) q += BigInt(1);
  return Number(neg ? -q : q);
}
