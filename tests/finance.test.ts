import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb } from "./helpers";
import { adminClient, advance, DELIVERED_PATH, placeOrder, staffClient } from "./m1-helpers";
import * as adAccounts from "@/app/api/v1/admin/finance/ad-accounts/route";
import * as accountCurrency from "@/app/api/v1/admin/finance/ad-accounts/[id]/currency/route";
import * as accountRates from "@/app/api/v1/admin/finance/ad-accounts/[id]/fx-rates/route";
import * as correctRate from "@/app/api/v1/admin/finance/fx-rates/[id]/correct/route";
import * as charges from "@/app/api/v1/admin/finance/courier-charges/route";
import * as voidChargeRoute from "@/app/api/v1/admin/finance/courier-charges/[id]/void/route";
import * as fees from "@/app/api/v1/admin/finance/courier-fees/route";
import * as transfers from "@/app/api/v1/admin/finance/transfers/route";
import * as transferGet from "@/app/api/v1/admin/finance/transfers/[id]/route";
import * as allocations from "@/app/api/v1/admin/finance/transfers/[id]/allocations/route";
import * as reverse from "@/app/api/v1/admin/finance/allocations/[id]/reverse/route";
import * as orderFinance from "@/app/api/v1/admin/finance/orders/[number]/route";
import * as closeRoute from "@/app/api/v1/admin/finance/orders/[number]/settlement/close/route";
import * as awaiting from "@/app/api/v1/admin/finance/awaiting-transfer/route";
import * as imports from "@/app/api/v1/admin/finance/imports/route";
import * as interpretations from "@/app/api/v1/admin/finance/field-interpretations/route";
import * as expensesRoute from "@/app/api/v1/admin/finance/expenses/route";
import { orders } from "@/server/db/schema";
import { convertSpend, mulDecimalsToInt, resolveFxRate, type CurrencyPeriod, type FxRow } from "@/server/finance/fx";
import { computeCourierMoney } from "@/server/finance/courier-money";
import { deriveSettlementStatus } from "@/server/finance/settlement";
import { resolveProductCost, type CostRow } from "@/server/finance/costs";
import { parseCsv } from "@/server/finance/courier-ledger";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());

const status = async (number: string) => (await db.select({ s: orders.settlementStatus }).from(orders).where(eq(orders.number, number)))[0].s;

describe("FX per ad account (pure)", () => {
  const hist = (currency: string, effectiveFrom: string): CurrencyPeriod => ({ currency, effectiveFrom, createdAt: new Date(`${effectiveFrom}T00:00:00Z`) });
  const rate = (id: string, acc: string, cur: string, r: string, from: string, supersedesId: string | null = null, created = from): FxRow => ({
    id,
    adAccountId: acc,
    currency: cur,
    rateDzd: r,
    effectiveFrom: from,
    supersedesId,
    createdAt: new Date(`${created}T12:00:00Z`),
  });

  it("uses the latest rate effective on the day; corrections supersede; accounts never share rates", () => {
    const rows = [rate("a1", "A", "USD", "240", "2026-01-01"), rate("a2", "A", "USD", "250", "2026-03-01"), rate("a3", "A", "USD", "251.5", "2026-03-01", "a2", "2026-03-02"), rate("b1", "B", "USD", "999", "2025-01-01")];
    expect(resolveFxRate(rows, "A", "USD", "2026-02-15")?.id).toBe("a1");
    expect(resolveFxRate(rows, "A", "USD", "2026-03-10")?.id).toBe("a3");
    expect(resolveFxRate(rows, "A", "USD", "2025-12-31")).toBeNull(); // never extrapolated backwards
    expect(resolveFxRate(rows, "B", "USD", "2026-03-10")?.id).toBe("b1");
    expect(resolveFxRate(rows, "A", "EUR", "2026-03-10")).toBeNull();
  });

  it("missing currency or rate → null + reason (marked incomplete, never guessed)", () => {
    const rows = [rate("a1", "A", "USD", "250", "2026-03-01")];
    expect(convertSpend("10", "2026-03-05", "A", [], rows)).toMatchObject({ status: "missing_currency", dzd: null });
    expect(convertSpend("10", "2026-02-05", "A", [hist("USD", "2026-01-01")], rows)).toMatchObject({ status: "missing_rate", dzd: null, currency: "USD" });
    expect(convertSpend("12.34", "2026-03-05", "A", [hist("USD", "2026-01-01")], rows)).toMatchObject({ status: "converted", dzd: 3085, rateId: "a1" });
    // currency switch on an account: EUR days need an EUR rate
    expect(convertSpend("5", "2026-04-02", "A", [hist("USD", "2026-01-01"), hist("EUR", "2026-04-01")], rows)).toMatchObject({ status: "missing_rate", currency: "EUR" });
  });

  it("exact decimal conversion, half away from zero", () => {
    expect(mulDecimalsToInt("0.5", "1")).toBe(1);
    expect(mulDecimalsToInt("12.3456", "250.123456")).toBe(3088);
    expect(mulDecimalsToInt("0.1", "0.3")).toBe(0);
    expect(mulDecimalsToInt("1.0005", "1000")).toBe(1001);
  });
});

describe("FX API", () => {
  it("admin configures currency + dated rates per account; corrections keep history; staff is refused", async () => {
    const admin = await adminClient();
    const staff = await staffClient(db);
    expect((await staff.call(adAccounts.GET, "GET", "/api/v1/admin/finance/ad-accounts")).status).toBe(403);

    const acc = (await admin.call(adAccounts.POST, "POST", "/api/v1/admin/finance/ad-accounts", { body: { metaAccountId: "act_1234567890", name: "Compte principal" } })).data.account;
    expect(acc.configuredCurrency).toBeNull(); // never assumed
    const p = { params: { id: acc.id } };
    // a rate before any currency is configured is refused
    expect((await admin.call(accountRates.POST, "POST", "/x", { ...p, body: { currency: "USD", rateDzd: "250", effectiveFrom: "2026-01-01" } })).status).toBe(409);
    expect((await admin.call(accountCurrency.POST, "POST", "/x", { ...p, body: { currency: "XYZ1", effectiveFrom: "2026-01-01" } })).status).toBe(422);
    expect((await admin.call(accountCurrency.POST, "POST", "/x", { ...p, body: { currency: "usd", effectiveFrom: "2026-01-01" } })).data.currency).toBe("USD");
    expect((await admin.call(accountRates.POST, "POST", "/x", { ...p, body: { currency: "EUR", rateDzd: "280", effectiveFrom: "2026-02-01" } })).status).toBe(409);
    const r1 = await admin.call(accountRates.POST, "POST", "/x", { ...p, body: { currency: "USD", rateDzd: "250,5", effectiveFrom: "2026-02-01" } });
    expect(r1.status).toBe(201);
    expect(r1.data.rate.rateDzd).toBe("250.500000");
    expect((await admin.call(accountRates.POST, "POST", "/x", { ...p, body: { currency: "USD", rateDzd: "-3", effectiveFrom: "2026-02-01" } })).status).toBe(422);
    const fix = await admin.call(correctRate.POST, "POST", "/x", { params: { id: r1.data.rate.id }, body: { rateDzd: "251", note: "Erreur de saisie" } });
    expect(fix.status).toBe(201);
    expect((await admin.call(correctRate.POST, "POST", "/x", { params: { id: r1.data.rate.id }, body: { rateDzd: "252", note: "again" } })).status).toBe(409);
    const list = await admin.call(accountRates.GET, "GET", "/x", p);
    expect(list.data.items).toHaveLength(2);
    expect(list.data.items.find((r: { id: string }) => r.id === r1.data.rate.id).superseded).toBe(true);
  });
});

describe("costs (pure)", () => {
  const row = (id: string, variantId: string | null, unitCost: number | null, from: string): CostRow => ({
    id,
    productId: "P",
    variantId,
    unitCost,
    packagingCost: null,
    handlingCost: null,
    validFrom: new Date(from),
    note: null,
    createdBy: null,
    createdAt: new Date(from),
  });
  it("variant-specific rows win over product defaults; future rows are ignored", () => {
    const rows = [row("p1", null, 100, "2026-01-01"), row("v1", "V", 120, "2026-02-01"), row("p2", null, 200, "2026-12-01")];
    expect(resolveProductCost(rows, "P", "V", new Date("2026-03-01"))?.id).toBe("v1");
    expect(resolveProductCost(rows, "P", "W", new Date("2026-03-01"))?.id).toBe("p1");
    expect(resolveProductCost(rows, "P", "V", new Date("2025-03-01"))).toBeNull();
  });
});

describe("courier money model (pure) — no double counting", () => {
  const order = { status: "delivered", subtotal: 10_000, discount: 1_000, shippingFee: 600, wilaya: "16", deliveredAt: new Date(), returnedAt: null, placedAt: new Date("2026-01-01") };
  const charge = (over: object) => ({ id: "c1", chargeType: "other" as const, amount: 150, settlement: "deducted_from_transfer" as const, verificationStatus: "verified" as const, voidedAt: null, ...over });

  it("delivered: revenue = product amount; the retained customer shipping fee is neither revenue nor cost", () => {
    const m = computeCourierMoney(order, [], [], 0);
    expect(m).toMatchObject({ productAmount: 9_000, revenue: 9_000, customerShippingFee: 600, courierRetainedShipping: 600, courierCollectedExpected: 9_600, expectedTransfer: 9_000, courierCosts: 0, complete: true });
  });

  it("an actual deduction lowers the expected transfer and counts once as a cost; voided charges are ignored", () => {
    const m = computeCourierMoney(order, [charge({}), charge({ id: "c2", amount: 999, voidedAt: new Date() })], [], 0);
    expect(m.expectedTransfer).toBe(8_850);
    expect(m.courierCosts).toBe(150);
    expect(m.revenue).toBe(9_000);
  });

  it("RTO: no revenue; a missing return fee makes the order incomplete (never 0)", () => {
    const rto = { ...order, status: "returned", returnedAt: new Date() };
    const m = computeCourierMoney(rto, [], [], 0);
    expect(m).toMatchObject({ revenue: 0, expectedTransfer: null, complete: false, rtoFee: { amount: null, basis: "missing" } });
    const fee = { id: "f1", feeType: "return_rto" as const, wilaya: null, deliveryType: null, amount: 300, rateBp: null, validFrom: new Date("2025-01-01"), verificationStatus: "pending_verification" as const };
    expect(computeCourierMoney(rto, [], [fee], 0).rtoFee).toEqual({ amount: 300, basis: "expected_unverified", sourceId: "f1" });
    const actual = computeCourierMoney(rto, [charge({ id: "c9", chargeType: "return_rto", amount: 350, settlement: "invoiced" })], [fee], 0);
    expect(actual.rtoFee).toEqual({ amount: 350, basis: "actual", sourceId: "c9" });
    expect(actual.courierCosts).toBe(350); // counted once
  });

  it("settlement status derives from allocations only", () => {
    expect(deriveSettlementStatus({ orderStatus: "delivered", expectedTransfer: 9000, allocated: 0, closed: false })).toBe("awaiting_transfer");
    expect(deriveSettlementStatus({ orderStatus: "delivered", expectedTransfer: 9000, allocated: 4000, closed: false })).toBe("partially_settled");
    expect(deriveSettlementStatus({ orderStatus: "delivered", expectedTransfer: 9000, allocated: 9000, closed: false })).toBe("settled");
    expect(deriveSettlementStatus({ orderStatus: "delivered", expectedTransfer: 9000, allocated: 9500, closed: false })).toBe("discrepancy");
    expect(deriveSettlementStatus({ orderStatus: "delivered", expectedTransfer: 9000, allocated: 8000, closed: true })).toBe("settled");
    expect(deriveSettlementStatus({ orderStatus: "out_for_delivery", expectedTransfer: 9000, allocated: 0, closed: false })).toBe("not_applicable");
  });
});

describe("charges, transfers and reconciliation (API)", () => {
  it("the fee schedule starts empty (nothing hard-coded); verified entries need evidence", async () => {
    const admin = await adminClient();
    expect((await admin.call(fees.GET, "GET", "/x")).data.items).toEqual([]);
    const noEvidence = await admin.call(fees.POST, "POST", "/x", { body: { feeType: "return_rto", amount: 300, validFrom: "2026-01-01", verificationStatus: "verified" } });
    expect(noEvidence.status).toBe(422);
    expect(noEvidence.data.error.fields.evidenceRef).toBe("evidence_required");
    const ok = await admin.call(fees.POST, "POST", "/x", { body: { feeType: "return_rto", amount: 300, validFrom: "2026-01-01" } });
    expect(ok.data.fee.verificationStatus).toBe("pending_verification");
  });

  it("one live charge per order and type; void then re-enter", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("jumpcore-1000-starter");
    await advance(admin, order.number, DELIVERED_PATH);
    const body = { orderNumber: order.number, chargeType: "delivery", amount: 200, settlement: "deducted_from_transfer", verificationStatus: "verified", evidenceType: "zr_statement", evidenceRef: "REL-001" };
    const c1 = await admin.call(charges.POST, "POST", "/x", { body });
    expect(c1.status).toBe(201);
    expect((await admin.call(charges.POST, "POST", "/x", { body })).status).toBe(409);
    expect((await admin.call(voidChargeRoute.POST, "POST", "/x", { params: { id: c1.data.charge.id }, body: { reason: "doublon" } })).status).toBe(200);
    expect((await admin.call(charges.POST, "POST", "/x", { body: { ...body, amount: 250 } })).status).toBe(201);
    const fin = await admin.call(orderFinance.GET, "GET", "/x", { params: { number: order.number } });
    expect(fin.data.money).toMatchObject({ expectedTransfer: order.subtotal - order.discount - 250, revenue: order.subtotal - order.discount });
  });

  it("transfers reconcile with delivered orders: partial, exact, reversal, cap, advance remainder, close", async () => {
    const admin = await adminClient();
    const a = await placeOrder("gripdash-phone-mount");
    const b = await placeOrder("lumencore-led-pair");
    const notDelivered = await placeOrder("snowfoam-cannon-lance");
    await advance(admin, a.order.number, DELIVERED_PATH);
    await advance(admin, b.order.number, DELIVERED_PATH);
    const expA = a.order.subtotal - a.order.discount;
    const expB = b.order.subtotal - b.order.discount;
    expect(await status(a.order.number)).toBe("awaiting_transfer");

    const waiting = await admin.call(awaiting.GET, "GET", "/x");
    expect(waiting.data.items.map((i: { number: string }) => i.number)).toEqual(expect.arrayContaining([a.order.number, b.order.number]));

    const total = expA + expB + 1_000; // includes an unexplained remainder (e.g. an advance)
    const t = await admin.call(transfers.POST, "POST", "/x", { body: { transferDate: "2026-11-25", amount: total, kind: "regular", externalRef: "ZR-PAY-1" } });
    expect(t.status).toBe(201);
    const tid = t.data.transfer.id;
    const alloc = (orderNumber: string, amount: number) => admin.call(allocations.POST, "POST", "/x", { params: { id: tid }, body: { orderNumber, amount } });

    expect((await alloc(notDelivered.order.number, 100)).status).toBe(409);
    const part = await alloc(a.order.number, 1_000);
    expect(part.data.settlementStatus).toBe("partially_settled");
    const rest = await alloc(a.order.number, expA - 1_000);
    expect(rest.data.settlementStatus).toBe("settled");
    // reversal = negative row; never edit
    const rev = await admin.call(reverse.POST, "POST", "/x", { params: { id: rest.data.allocation.id }, body: { note: "mauvaise commande" } });
    expect(rev.data.settlementStatus).toBe("partially_settled");
    expect((await admin.call(reverse.POST, "POST", "/x", { params: { id: rest.data.allocation.id }, body: { note: "again" } })).status).toBe(409);
    expect((await alloc(a.order.number, expA - 1_000)).data.settlementStatus).toBe("settled");
    expect((await alloc(b.order.number, total)).status).toBe(409); // cannot exceed the unallocated remainder
    await alloc(b.order.number, expB - 500);
    expect(await status(b.order.number)).toBe("partially_settled");
    const tv = await admin.call(transferGet.GET, "GET", "/x", { params: { id: tid } });
    expect(tv.data.unallocated).toBe(1_500);
    // admin accepts the short payment as final (audited)
    expect((await admin.call(closeRoute.POST, "POST", "/x", { params: { number: b.order.number }, body: { note: "Écart accepté après vérification du relevé" } })).data.settlementStatus).toBe("settled");
  });

  it("settlement files are stored raw until a real ZR parser exists; re-import is refused", async () => {
    const admin = await adminClient();
    const content = 'tracking;montant;"note"\r\nZR-1;"1 200";"a; b"\r\nZR-2;800;""\r\n';
    const r = await admin.call(imports.POST, "POST", "/x", { body: { fileName: "versements.csv", content } });
    expect(r.status).toBe(201);
    expect(r.data.import).toMatchObject({ status: "awaiting_parser", rowCount: 2, header: ["tracking", "montant", "note"] });
    expect((await admin.call(imports.POST, "POST", "/x", { body: { fileName: "copie.csv", content } })).status).toBe(409);
    expect(parseCsv(content)[1]).toEqual(["ZR-1", "1 200", "a; b"]);
  });

  it("undocumented courier fields get a meaning only with evidence", async () => {
    const admin = await adminClient();
    expect((await admin.call(interpretations.POST, "POST", "/x", { body: { fieldPath: "supplier_payment.labelingAmount", meaning: "Frais d’étiquetage", evidenceType: "zr_contract" } })).status).toBe(422);
    const ok = await admin.call(interpretations.POST, "POST", "/x", { body: { fieldPath: "supplier_payment.labelingAmount", chargeType: "labeling", meaning: "Frais d’étiquetage", evidenceType: "zr_contract", evidenceRef: "Contrat 2026 art. 4" } });
    expect(ok.status).toBe(201);
    expect((await admin.call(interpretations.POST, "POST", "/x", { body: { fieldPath: "supplier_payment.labelingAmount", meaning: "x", evidenceType: "other", evidenceRef: "y" } })).status).toBe(409);
  });

  it("expenses require a positive amount", async () => {
    const admin = await adminClient();
    expect((await admin.call(expensesRoute.POST, "POST", "/x", { body: { expenseDate: "2026-11-01", category: "Centre d’appels", amount: 0 } })).status).toBe(422);
    expect((await admin.call(expensesRoute.POST, "POST", "/x", { body: { expenseDate: "2026-11-01", category: "Centre d’appels", amount: 45_000 } })).status).toBe(201);
  });
});
