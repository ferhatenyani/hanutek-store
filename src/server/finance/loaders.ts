import "server-only";
import { and, asc, between, desc, eq, gte, inArray, isNull, lt } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { orderEvents, orderItems, orders, products } from "../db/schema";
import { courierEvents } from "../db/schema-courier";
import { courierCharges, courierFeeSchedule, expenses, orderCostOverrides, orderCostSnapshots, transferAllocations } from "../db/schema-finance";
import { adAccountCurrencyHistory, fxRates, metaAdAccounts, metaAds, metaAdsets, metaCampaigns, metaInsightsDaily, orderAttributions } from "../db/schema-meta";
import { getSettings } from "../integrations/store";
import type { CostType, OrderStatusId } from "@/lib/domain";
import type { DsOrder, FinanceDataset } from "./engine/types";

/*
 * Builds the frozen finance dataset for a period. Cohort = orders PLACED
 * between `from` and `to` (inclusive calendar days, Africa/Algiers, UTC+1 no DST).
 * Ad spend = Meta insights rows whose (ad-account-timezone) day falls in the
 * same calendar range, for the CURRENT attribution setting only (no double
 * counting when the setting was changed).
 */

export const REPORT_TZ = "Africa/Algiers";
const ALGIERS_OFFSET = "+01:00";

export const dayStart = (iso: string) => new Date(`${iso}T00:00:00${ALGIERS_OFFSET}`);
export const nextDay = (iso: string) => new Date(dayStart(iso).getTime() + 86_400_000);
export const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: REPORT_TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

export async function loadFinanceDataset(d: DbOrTx, from: string, to: string, asOf = new Date()): Promise<FinanceDataset> {
  const rows = await d
    .select()
    .from(orders)
    .where(and(gte(orders.placedAt, dayStart(from)), lt(orders.placedAt, nextDay(to))))
    .orderBy(asc(orders.number));
  const ids = rows.map((o) => o.id);
  const none = ids.length === 0;
  const [items, snaps, overrides, charges, allocs, events, attrs, issues] = none
    ? [[], [], [], [], [], [], [], []]
    : await Promise.all([
        d.select().from(orderItems).where(inArray(orderItems.orderId, ids)),
        d.select().from(orderCostSnapshots).where(inArray(orderCostSnapshots.orderId, ids)),
        d.select().from(orderCostOverrides).where(inArray(orderCostOverrides.orderId, ids)).orderBy(desc(orderCostOverrides.createdAt)),
        d.select().from(courierCharges).where(inArray(courierCharges.orderId, ids)),
        d.select({ orderId: transferAllocations.orderId, amount: transferAllocations.amount }).from(transferAllocations).where(inArray(transferAllocations.orderId, ids)),
        d.select({ orderId: orderEvents.orderId, status: orderEvents.status }).from(orderEvents).where(inArray(orderEvents.orderId, ids)),
        d.select().from(orderAttributions).where(inArray(orderAttributions.orderId, ids)),
        d
          .select({ orderId: courierEvents.orderId })
          .from(courierEvents)
          .where(and(inArray(courierEvents.orderId, ids), inArray(courierEvents.mappingResult, ["unmapped", "unknown_value", "blocked_transition"]), isNull(courierEvents.reviewedAt))),
      ]);

  const dsOrders: DsOrder[] = rows.map((o) => {
    const ov: Partial<Record<CostType, number>> = {};
    for (const r of overrides) if (r.orderId === o.id && ov[r.costType] === undefined) ov[r.costType] = r.amount;
    const a = attrs.find((x) => x.orderId === o.id);
    return {
      id: o.id,
      number: o.number,
      status: o.status,
      placedAt: o.placedAt.toISOString(),
      placedDay: localDay(o.placedAt),
      deliveredAt: o.deliveredAt?.toISOString() ?? null,
      returnedAt: o.returnedAt?.toISOString() ?? null,
      subtotal: o.subtotal,
      discount: o.discount,
      shippingFee: o.shippingFee,
      wilaya: o.shipWilaya,
      settlementStatus: o.settlementStatus,
      settlementClosed: Boolean(o.settlementClosedAt),
      reached: [...new Set(events.filter((e) => e.orderId === o.id).map((e) => e.status as OrderStatusId))].sort(),
      attribution: a ? { campaignId: a.metaCampaignId, adsetId: a.metaAdsetId, adId: a.metaAdId } : null,
      items: items
        .filter((i) => i.orderId === o.id)
        .sort((x, y) => x.id.localeCompare(y.id))
        .map((i) => {
          const s = snaps.find((x) => x.orderItemId === i.id);
          return {
            id: i.id,
            productId: i.productId,
            slug: i.productSlug,
            name: i.productName,
            qty: i.qty,
            unitPrice: i.unitPrice,
            lineTotal: i.lineTotal,
            unitCost: s?.unitCost ?? null,
            packagingCost: s?.packagingCost ?? null,
            handlingCost: s?.handlingCost ?? null,
            snapshotted: Boolean(s),
          };
        }),
      overrides: ov,
      charges: charges
        .filter((c) => c.orderId === o.id)
        .sort((x, y) => x.id.localeCompare(y.id))
        .map((c) => ({ id: c.id, chargeType: c.chargeType, amount: c.amount, settlement: c.settlement, verificationStatus: c.verificationStatus, voided: Boolean(c.voidedAt) })),
      allocated: allocs.filter((x) => x.orderId === o.id).reduce((s, x) => s + x.amount, 0),
      courierIssues: issues.filter((x) => x.orderId === o.id).length,
    };
  });

  const { config } = await getSettings("meta", d);
  const attribution = config.attributionWindows.join(",");
  const [fees, spend, accounts, hist, rates, exp] = await Promise.all([
    d.select().from(courierFeeSchedule).orderBy(asc(courierFeeSchedule.validFrom), asc(courierFeeSchedule.id)),
    d
      .select()
      .from(metaInsightsDaily)
      .where(and(between(metaInsightsDaily.date, from, to), eq(metaInsightsDaily.attributionSetting, attribution)))
      .orderBy(asc(metaInsightsDaily.date), asc(metaInsightsDaily.adId)),
    d.select().from(metaAdAccounts).orderBy(asc(metaAdAccounts.metaAccountId)),
    d.select().from(adAccountCurrencyHistory).orderBy(asc(adAccountCurrencyHistory.effectiveFrom), asc(adAccountCurrencyHistory.createdAt)),
    d.select().from(fxRates).orderBy(asc(fxRates.effectiveFrom), asc(fxRates.createdAt)),
    d.select().from(expenses).where(and(isNull(expenses.voidedAt), between(expenses.expenseDate, from, to))).orderBy(asc(expenses.expenseDate), asc(expenses.id)),
  ]);

  const campaignIds = [...new Set([...spend.map((s) => s.campaignId), ...dsOrders.map((o) => o.attribution?.campaignId).filter((x): x is string => Boolean(x))])];
  const adsetIds = [...new Set([...spend.map((s) => s.adsetId), ...dsOrders.map((o) => o.attribution?.adsetId).filter((x): x is string => Boolean(x))])];
  const adIds = [...new Set([...spend.map((s) => s.adId), ...dsOrders.map((o) => o.attribution?.adId).filter((x): x is string => Boolean(x))])];
  const productIds = [...new Set(items.map((i) => i.productId).filter((x): x is string => Boolean(x)))];
  const [cn, sn, an, pn] = await Promise.all([
    campaignIds.length ? d.select({ id: metaCampaigns.id, name: metaCampaigns.name }).from(metaCampaigns).where(inArray(metaCampaigns.id, campaignIds)) : [],
    adsetIds.length ? d.select({ id: metaAdsets.id, name: metaAdsets.name }).from(metaAdsets).where(inArray(metaAdsets.id, adsetIds)) : [],
    adIds.length ? d.select({ id: metaAds.id, name: metaAds.name }).from(metaAds).where(inArray(metaAds.id, adIds)) : [],
    productIds.length ? d.select({ id: products.id, name: products.name }).from(products).where(inArray(products.id, productIds)) : [],
  ]);
  const toMap = (xs: { id: string; name: string | null }[]) => Object.fromEntries(xs.filter((x) => x.name).map((x) => [x.id, x.name!]));

  return {
    schema: 1,
    period: { from, to, timezone: REPORT_TZ },
    asOf: asOf.toISOString(),
    orders: dsOrders,
    feeSchedule: fees.map((f) => ({ id: f.id, feeType: f.feeType, wilaya: f.wilaya, deliveryType: f.deliveryType, amount: f.amount, rateBp: f.rateBp, validFrom: f.validFrom.toISOString(), verificationStatus: f.verificationStatus })),
    adAccounts: accounts.map((a) => ({
      id: a.id,
      metaAccountId: a.metaAccountId,
      name: a.name,
      timezone: a.timezoneName,
      metaReportedCurrency: a.metaReportedCurrency,
      currencyHistory: hist.filter((h) => h.adAccountId === a.id).map((h) => ({ currency: h.currency, effectiveFrom: h.effectiveFrom, createdAt: h.createdAt.toISOString() })),
      fxRates: rates.filter((r) => r.adAccountId === a.id).map((r) => ({ id: r.id, currency: r.currency, rateDzd: r.rateDzd, effectiveFrom: r.effectiveFrom, supersedesId: r.supersedesId, createdAt: r.createdAt.toISOString() })),
    })),
    adSpend: spend.map((s) => ({
      adAccountId: s.adAccountId,
      date: s.date,
      campaignId: s.campaignId,
      adsetId: s.adsetId,
      adId: s.adId,
      spendAcct: s.spendAcct,
      purchases: s.purchases,
      purchaseValueAcct: s.purchaseValueAcct,
    })),
    expenses: exp.map((x) => ({ id: x.id, date: x.expenseDate, category: x.category, amount: x.amount, allocation: x.allocation, productId: x.productId, metaCampaignId: x.metaCampaignId })),
    entityNames: { campaigns: toMap(cn), adsets: toMap(sn), ads: toMap(an), products: toMap(pn) },
  };
}
