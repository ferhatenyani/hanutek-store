import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb } from "./helpers";
import { adminClient, advance, DELIVERED_PATH, placeOrder, staffClient } from "./m1-helpers";
import * as summaryRoute from "@/app/api/v1/admin/finance/summary/route";
import * as runsRoute from "@/app/api/v1/admin/finance/profit-runs/route";
import * as runRoute from "@/app/api/v1/admin/finance/profit-runs/[id]/route";
import * as verifyRoute from "@/app/api/v1/admin/finance/profit-runs/[id]/verify/route";
import * as productCosts from "@/app/api/v1/admin/finance/product-costs/route";
import * as adAccounts from "@/app/api/v1/admin/finance/ad-accounts/route";
import * as accountCurrency from "@/app/api/v1/admin/finance/ad-accounts/[id]/currency/route";
import * as accountRates from "@/app/api/v1/admin/finance/ad-accounts/[id]/fx-rates/route";
import * as charges from "@/app/api/v1/admin/finance/courier-charges/route";
import * as expensesRoute from "@/app/api/v1/admin/finance/expenses/route";
import { computeFinance, orderEconomics, splitInt } from "@/server/finance/engine/compute";
import { DEFAULT_FINANCE_CONFIG, type DsOrder, type FinanceDataset } from "@/server/finance/engine/types";
import { canonicalJson } from "@/server/lib/canonical";
import { localDay } from "@/server/finance/loaders";
import { metaInsightsDaily } from "@/server/db/schema-meta";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());

// ------------------------------------------------------------ golden dataset (pure)

const item = (over: Partial<DsOrder["items"][number]> = {}) => ({
  id: "i-" + Math.random().toString(36).slice(2, 6),
  productId: "P1",
  slug: "dashcam",
  name: "Dash cam",
  qty: 1,
  unitPrice: 10_000,
  lineTotal: 10_000,
  unitCost: 4_000,
  packagingCost: 100,
  handlingCost: 50,
  snapshotted: true,
  ...over,
});
const order = (number: string, status: DsOrder["status"], over: Partial<DsOrder> = {}): DsOrder => ({
  id: number,
  number,
  status,
  placedAt: "2026-11-05T10:00:00.000Z",
  placedDay: "2026-11-05",
  deliveredAt: status === "delivered" ? "2026-11-08T10:00:00.000Z" : null,
  returnedAt: status === "returned" ? "2026-11-09T10:00:00.000Z" : null,
  subtotal: 10_000,
  discount: 1_000,
  shippingFee: 600,
  wilaya: "16",
  settlementStatus: status === "delivered" ? "awaiting_transfer" : "not_applicable",
  settlementClosed: false,
  reached: ["pending", "confirmed", "packed", "shipped", status].filter((v, i, a) => a.indexOf(v) === i) as DsOrder["reached"],
  attribution: null,
  items: [item()],
  overrides: {},
  charges: [],
  allocated: 0,
  courierIssues: 0,
  ...over,
});

function dataset(extra: { orders?: DsOrder[]; withoutCurrencyAccount?: boolean } = {}): FinanceDataset {
  const d1 = order("HT-000001", "delivered", {
    charges: [{ id: "c1", chargeType: "delivery", amount: 200, settlement: "deducted_from_transfer", verificationStatus: "verified", voided: false }],
    settlementClosed: true,
    settlementStatus: "settled",
    allocated: 8_500,
    attribution: { campaignId: "C1", adsetId: "S1", adId: "A1" },
  });
  const r1 = order("HT-000002", "returned");
  const c1 = order("HT-000003", "cancelled", { reached: ["pending", "cancelled"] });
  const o1 = order("HT-000004", "shipped");
  return {
    schema: 1,
    period: { from: "2026-11-01", to: "2026-11-30", timezone: "Africa/Algiers" },
    asOf: "2026-12-31T00:00:00.000Z",
    orders: extra.orders ?? [d1, r1, c1, o1],
    feeSchedule: [{ id: "f1", feeType: "return_rto", wilaya: "16", deliveryType: null, amount: 300, rateBp: null, validFrom: "2026-01-01T00:00:00.000Z", verificationStatus: "pending_verification" }],
    adAccounts: [
      {
        id: "AA",
        metaAccountId: "act_111",
        name: "A",
        timezone: "Africa/Algiers",
        metaReportedCurrency: "USD",
        currencyHistory: [{ currency: "USD", effectiveFrom: "2026-01-01", createdAt: "2026-01-01T00:00:00.000Z" }],
        fxRates: [{ id: "r1", currency: "USD", rateDzd: "250.000000", effectiveFrom: "2026-11-01", supersedesId: null, createdAt: "2026-11-01T00:00:00.000Z" }],
      },
      ...(extra.withoutCurrencyAccount ? [{ id: "BB", metaAccountId: "act_222", name: "B", timezone: "Europe/Paris", metaReportedCurrency: "EUR", currencyHistory: [], fxRates: [] }] : []),
    ],
    adSpend: [
      { adAccountId: "AA", date: "2026-11-10", campaignId: "C1", adsetId: "S1", adId: "A1", spendAcct: "10.0000", purchases: 2, purchaseValueAcct: "60.0000" },
      { adAccountId: "AA", date: "2026-11-11", campaignId: "C1", adsetId: "S1", adId: "A2", spendAcct: "4.0000", purchases: 0, purchaseValueAcct: "0.0000" },
      ...(extra.withoutCurrencyAccount ? [{ adAccountId: "BB", date: "2026-11-12", campaignId: "C9", adsetId: "S9", adId: "A9", spendAcct: "7.5000", purchases: 0, purchaseValueAcct: "0" }] : []),
    ],
    expenses: [{ id: "e1", date: "2026-11-15", category: "Centre d’appels", amount: 1_000, allocation: "none", productId: null, metaCampaignId: null }],
    entityNames: { campaigns: { C1: "Prospection" }, adsets: {}, ads: { A1: "Vidéo A" }, products: { P1: "Dash cam" } },
  };
}

describe("finance engine (pure, golden figures)", () => {
  it("delivered order: product amount is revenue; retained shipping fee excluded; closed short transfer is a cost", () => {
    const e = orderEconomics(dataset().orders[0], []);
    // expected transfer 9 000 − 200 deducted = 8 800; closed at 8 500 → 300 shortfall
    expect(e).toMatchObject({ revenue: 9_000, productCost: 4_000, packaging: 100, handling: 50, courierCharges: 200, transferShortfall: 300, contribution: 4_350 });
  });

  it("RTO: no revenue, product back in stock, return fee from the (unverified) schedule; missing fee → incomplete, never 0", () => {
    const ds = dataset();
    const fees = ds.feeSchedule.map((f) => ({ ...f, validFrom: new Date(f.validFrom) }));
    const rto = orderEconomics(ds.orders[1], fees);
    expect(rto).toMatchObject({ revenue: 0, productCost: 0, rtoFee: 300, rtoFeeBasis: "expected_unverified", contribution: -450, unverified: true });
    const other = orderEconomics(order("HT-9", "return_in_progress", { wilaya: "31" }), fees);
    expect(other).toMatchObject({ rtoFee: null, rtoFeeBasis: "missing", contribution: null });
    expect(other.missing).toContain("Frais de retour (RTO) inconnus");
  });

  it("totals, CPA, break-even and net profit (explicit request only)", () => {
    const r = computeFinance(dataset(), { ...DEFAULT_FINANCE_CONFIG, includeNetProfit: true });
    expect(r.counts).toMatchObject({ submitted: 4, delivered: 1, rto: 1, cancelled: 1, open: 1 });
    expect(r.revenue).toMatchObject({ submittedValue: 36_000, deliveredRevenue: 9_000, courierRetainedShipping: 600, cashReceived: 8_500 });
    expect(r.contribution.amount).toBe(3_900);
    expect(r.adSpend).toMatchObject({ dzd: 3_500, complete: true });
    expect(r.cpa).toEqual({ submitted: 875, delivered: 3_500 });
    expect(r.breakEven.cpaPerSubmitted).toBe(1_300); // 3 900 / (1 delivered + 1 RTO + 1 cancelled)
    expect(r.breakEven.cpaPerDelivered).toBe(3_900);
    expect(r.rates.delivery).toBe(0.5);
    expect(r.metaReported).toMatchObject({ purchases: 2, purchaseValueDzd: 15_000 });
    expect(r.netProfit).toEqual({ contribution: 3_900, adSpend: 3_500, expenses: 1_000, amount: -600, complete: true });
    expect(r.complete).toBe(true);
    expect(r.issues.map((i) => i.code)).toContain("unverified_values");
    expect(r.trace.at(-1)).toMatchObject({ label: "Bénéfice net", result: -600 });
    // live view: no net profit
    expect(computeFinance(dataset(), DEFAULT_FINANCE_CONFIG).netProfit).toBeNull();
  });

  it("missing costs and missing exchange rates make the result incomplete — nothing is guessed", () => {
    const ds = dataset({ withoutCurrencyAccount: true });
    ds.orders.push(order("HT-000005", "delivered", { items: [item({ unitCost: null })] }));
    const r = computeFinance(ds, { ...DEFAULT_FINANCE_CONFIG, includeNetProfit: true });
    expect(r.complete).toBe(false);
    expect(r.adSpend).toMatchObject({ dzd: null, knownDzd: 3_500, complete: false });
    expect(r.cpa).toEqual({ submitted: null, delivered: null });
    expect(r.breakEven.cpaPerSubmitted).toBeNull();
    expect(r.contribution).toMatchObject({ amount: 3_900, incompleteOrders: 1 });
    expect(r.netProfit?.complete).toBe(false);
    const codes = r.issues.filter((i) => i.severity === "blocking").map((i) => i.code).sort();
    expect(codes).toEqual(["missing_fx_rate", "missing_product_cost"]);
    expect(r.issues.find((i) => i.code === "missing_fx_rate")!.examples[0]).toContain("devise non configurée");
    expect(r.issues.map((i) => i.code)).toContain("timezone_mismatch");
  });

  it("breakdowns: backend attribution by ad with a 'non attribué' bucket; spend joined per ad", () => {
    const r = computeFinance(dataset(), DEFAULT_FINANCE_CONFIG);
    const a1 = r.breakdowns.byAd.find((x) => x.key === "A1")!;
    expect(a1).toMatchObject({ name: "Vidéo A", submitted: 1, delivered: 1, spendDzd: 2_500, cpaDelivered: 2_500, contribution: 4_350 });
    const a2 = r.breakdowns.byAd.find((x) => x.key === "A2")!;
    expect(a2).toMatchObject({ submitted: 0, spendDzd: 1_000, cpaDelivered: null });
    expect(r.breakdowns.byAd.find((x) => x.key === "non_attribue")).toMatchObject({ name: "Non attribué", submitted: 3 });
    expect(r.breakdowns.byProduct[0]).toMatchObject({ key: "P1", revenue: 9_000 });
  });

  it("cohort maturity: young cohorts and parcels still on the road are flagged provisional", () => {
    const ds = dataset();
    ds.asOf = "2026-11-10T00:00:00.000Z";
    const r = computeFinance(ds, DEFAULT_FINANCE_CONFIG);
    expect(r.maturity.mature).toBe(false);
    expect(r.issues.map((i) => i.code)).toContain("immature_cohort");
  });

  it("deterministic: same inputs (in any order) → byte-identical result", () => {
    const a = computeFinance(dataset(), DEFAULT_FINANCE_CONFIG);
    const ds = dataset();
    ds.orders.reverse();
    const b = computeFinance(ds, DEFAULT_FINANCE_CONFIG);
    expect(canonicalJson(a)).toBe(canonicalJson(b));
    expect(splitInt(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitInt(7, [0, 0])).toEqual([7, 0]);
  });
});

// ------------------------------------------------------------ DB + API

describe("profit runs (explicit, frozen, reproducible)", () => {
  it("summary never includes net profit; a profit run freezes its inputs and can be verified", async () => {
    const admin = await adminClient();
    const { order: o, product } = await placeOrder("jumpcore-1000-starter");
    expect(
      (await admin.call(productCosts.POST, "POST", "/x", { body: { productId: product.id, variantId: null, unitCost: 3_000, packagingCost: 80, handlingCost: 40, validFrom: new Date(Date.now() - 86_400_000).toISOString() } })).status,
    ).toBe(201);
    await advance(admin, o.number, DELIVERED_PATH);
    const acc = (await admin.call(adAccounts.POST, "POST", "/x", { body: { metaAccountId: "act_5555555555", name: "Principal" } })).data.account;
    const today = localDay(new Date());
    await admin.call(accountCurrency.POST, "POST", "/x", { params: { id: acc.id }, body: { currency: "USD", effectiveFrom: "2026-01-01" } });
    await admin.call(accountRates.POST, "POST", "/x", { params: { id: acc.id }, body: { currency: "USD", rateDzd: "250", effectiveFrom: "2026-01-01" } });
    await db.insert(metaInsightsDaily).values({ adId: "1001", date: today, attributionSetting: "7d_click,1d_view", adAccountId: acc.id, adsetId: "2001", campaignId: "3001", spendAcct: "8.0000", impressions: 1000 });
    await admin.call(expensesRoute.POST, "POST", "/x", { body: { expenseDate: today, category: "Logiciel", amount: 500 } });

    const live = await admin.call(summaryRoute.GET, "GET", "/x", { query: { from: today, to: today } });
    expect(live.status).toBe(200);
    expect(live.data.netProfit).toBeNull();
    expect(live.data.revenue.deliveredRevenue).toBe(o.subtotal - o.discount);
    expect(live.data.adSpend.dzd).toBe(2_000);

    const staff = await staffClient(db);
    expect((await staff.call(runsRoute.POST, "POST", "/x", { body: { from: today, to: today } })).status).toBe(403);

    const created = await admin.call(runsRoute.POST, "POST", "/x", { body: { from: today, to: today } });
    expect(created.status).toBe(201);
    const expectedContribution = o.subtotal - o.discount - 3_000 - 80 - 40;
    expect(created.data.result.netProfit).toMatchObject({ contribution: expectedContribution, adSpend: 2_000, expenses: 500, amount: expectedContribution - 2_500 });
    const id = created.data.run.id;
    expect((await admin.call(verifyRoute.POST, "POST", "/x", { params: { id } })).data.reproducible).toBe(true);

    // new data AFTER the run never changes it
    await admin.call(charges.POST, "POST", "/x", { body: { orderNumber: o.number, chargeType: "other", amount: 999, settlement: "invoiced" } });
    const stored = await admin.call(runRoute.GET, "GET", "/x", { params: { id } });
    expect(stored.data.run.result.netProfit.amount).toBe(expectedContribution - 2_500);
    expect((await admin.call(verifyRoute.POST, "POST", "/x", { params: { id } })).data.reproducible).toBe(true);
    // a new run sees the new data (different inputs hash)
    const again = await admin.call(runsRoute.POST, "POST", "/x", { body: { from: today, to: today } });
    expect(again.data.run.inputsHash).not.toBe(created.data.run.inputsHash);
    expect(again.data.result.netProfit.amount).toBe(expectedContribution - 999 - 2_500);
    const list = await admin.call(runsRoute.GET, "GET", "/x");
    expect(list.data.items).toHaveLength(2);
  });

  it("rejects inverted or oversized periods", async () => {
    const admin = await adminClient();
    expect((await admin.call(summaryRoute.GET, "GET", "/x", { query: { from: "2026-11-30", to: "2026-11-01" } })).status).toBe(422);
    expect((await admin.call(runsRoute.POST, "POST", "/x", { body: { from: "2024-01-01", to: "2026-11-01" } })).status).toBe(422);
  });
});
