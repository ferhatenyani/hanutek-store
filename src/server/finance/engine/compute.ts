import { convertSpend, type CurrencyPeriod, type FxRow } from "../fx";
import { expectedFee, type FeeEntryIn } from "../courier-money";
import {
  FINANCE_ENGINE_VERSION,
  type Basis,
  type DsOrder,
  type FinanceConfig,
  type FinanceDataset,
  type Figure,
  type Issue,
  type TraceStep,
} from "./types";

/*
 * PURE deterministic finance engine. Same (dataset, config) → same result,
 * byte for byte (sorted outputs, integer DZD, no clock, no randomness).
 *
 * Business rules (META_INTEGRATION_PROGRESS.md §0.0-4, §E):
 *  - cohort = orders PLACED in the period; "submitted" = every placed order;
 *  - revenue is recognised only for DELIVERED orders: product amount
 *    (subtotal − discount). The customer shipping fee is retained by the
 *    courier → neither revenue nor cost. Submitted value is never revenue.
 *  - RTO (return_in_progress / returned): no revenue; costs = return fee
 *    (actual → schedule estimate → MISSING, never 0) + packaging + handling;
 *    the product itself goes back to stock (no product cost unless overridden).
 *  - courier charges count once (actual, with evidence); transfers are cash
 *    reconciliation; a closed settlement short of the expected transfer is an
 *    actual, unexplained cost ("écart de versement").
 *  - ad spend → DZD only with the manually entered per-account rates; a
 *    missing rate makes every dependent figure incomplete.
 *  - net profit only when config.includeNetProfit (explicit request).
 */

type Group = "delivered" | "rto" | "cancelled" | "open";
const groupOf = (s: string): Group =>
  s === "delivered" ? "delivered" : s === "return_in_progress" || s === "returned" ? "rto" : s === "cancelled" ? "cancelled" : "open";

const div = (a: number, b: number) => (b > 0 ? a / b : null);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const DAY = 86_400_000;

export interface OrderEcon {
  number: string;
  status: string;
  group: Group;
  placedDay: string;
  submittedValue: number;
  revenue: number;
  productCost: number | null;
  packaging: number;
  handling: number;
  otherCost: number;
  courierCharges: number;
  rtoFee: number | null;
  rtoFeeBasis: Basis | null;
  transferShortfall: number;
  /** null when a required cost is unknown */
  contribution: number | null;
  costsKnown: number;
  allocated: number;
  missing: string[];
  warnings: string[];
  unverified: boolean;
}

/** PURE: economics of one order. */
export function orderEconomics(o: DsOrder, fees: FeeEntryIn[]): OrderEcon {
  const g = groupOf(o.status);
  const live = o.charges.filter((c) => !c.voided);
  const productAmount = Math.max(0, o.subtotal - o.discount);
  const missing: string[] = [];
  const warnings: string[] = [];
  let unverified = live.some((c) => c.verificationStatus !== "verified");

  const fromItems = (k: "unitCost" | "packagingCost" | "handlingCost") => {
    let total = 0;
    let unknown = false;
    for (const i of o.items) {
      const v = i[k];
      if (v === null) unknown = true;
      else total += v * i.qty;
    }
    return { total, unknown };
  };
  const ov = o.overrides;
  const product = ov.product !== undefined ? { total: ov.product, unknown: false } : fromItems("unitCost");
  const pack = ov.packaging !== undefined ? { total: ov.packaging, unknown: false } : fromItems("packagingCost");
  const hand = ov.handling !== undefined ? { total: ov.handling, unknown: false } : fromItems("handlingCost");
  const other = ov.other ?? 0;

  const base: OrderEcon = {
    number: o.number,
    status: o.status,
    group: g,
    placedDay: o.placedDay,
    submittedValue: productAmount,
    revenue: 0,
    productCost: 0,
    packaging: 0,
    handling: 0,
    otherCost: 0,
    courierCharges: 0,
    rtoFee: null,
    rtoFeeBasis: null,
    transferShortfall: 0,
    contribution: null,
    costsKnown: 0,
    allocated: o.allocated,
    missing,
    warnings,
    unverified: false,
  };
  if (g === "open") return base; // pipeline only

  if (g === "cancelled") {
    const charges = sum(live, (c) => c.amount);
    const costs = charges + other;
    return { ...base, otherCost: other, courierCharges: charges, contribution: -costs, costsKnown: costs, unverified };
  }

  if (pack.unknown || hand.unknown) warnings.push("Coût d’emballage ou de préparation non renseigné (compté 0)");
  if (g === "delivered") {
    if (product.unknown) missing.push("Coût d’achat manquant");
    const charges = sum(live, (c) => c.amount);
    const deducted = sum(live.filter((c) => c.settlement === "deducted_from_transfer"), (c) => c.amount);
    const expectedTransfer = productAmount - deducted;
    let shortfall = 0;
    if (o.settlementClosed && o.allocated < expectedTransfer) shortfall = expectedTransfer - o.allocated;
    if (o.allocated > expectedTransfer) warnings.push("Versement supérieur au montant attendu (écart non compté en recette)");
    if (o.shippingFee === 0) warnings.push("Frais de livraison client à 0 : vérifier si le transporteur a déduit des frais");
    const known = (product.unknown ? 0 : product.total) + pack.total + hand.total + other + charges + shortfall;
    return {
      ...base,
      revenue: productAmount,
      productCost: product.unknown ? null : product.total,
      packaging: pack.total,
      handling: hand.total,
      otherCost: other,
      courierCharges: charges,
      transferShortfall: shortfall,
      costsKnown: known,
      contribution: product.unknown ? null : productAmount - known,
      unverified,
    };
  }

  // RTO
  const rtoCharge = live.find((c) => c.chargeType === "return_rto");
  let rtoFee: number | null = null;
  let rtoBasis: Basis = "missing";
  if (rtoCharge) {
    rtoFee = rtoCharge.amount;
    rtoBasis = "actual";
  } else {
    const e = expectedFee(fees, "return_rto", o.wilaya, null, new Date(o.returnedAt ?? o.placedAt));
    if (e && e.amount !== null) {
      rtoFee = e.amount;
      rtoBasis = e.verificationStatus === "verified" ? "expected" : "expected_unverified";
      if (rtoBasis === "expected_unverified") unverified = true;
    } else missing.push("Frais de retour (RTO) inconnus");
  }
  const otherCharges = sum(live.filter((c) => c !== rtoCharge), (c) => c.amount);
  const damaged = ov.product ?? 0; // product back in stock unless an override records a loss
  const known = (rtoFee ?? 0) + otherCharges + pack.total + hand.total + other + damaged;
  return {
    ...base,
    productCost: damaged,
    packaging: pack.total,
    handling: hand.total,
    otherCost: other,
    courierCharges: otherCharges,
    rtoFee,
    rtoFeeBasis: rtoBasis,
    costsKnown: known,
    contribution: rtoFee === null ? null : -known,
    unverified,
  };
}

// ------------------------------------------------------------ ad spend

export interface SpendLine {
  adAccountId: string;
  date: string;
  campaignId: string;
  adsetId: string;
  adId: string;
  dzd: number | null;
  currency: string | null;
  amountAcct: string;
  status: string;
  metaPurchases: number;
  metaValueDzd: number | null;
}

export function convertAllSpend(ds: FinanceDataset): SpendLine[] {
  const acc = new Map(ds.adAccounts.map((a) => [a.id, a]));
  return ds.adSpend.map((s) => {
    const a = acc.get(s.adAccountId);
    const hist: CurrencyPeriod[] = (a?.currencyHistory ?? []).map((h) => ({ currency: h.currency, effectiveFrom: h.effectiveFrom, createdAt: new Date(h.createdAt) }));
    const rows: FxRow[] = (a?.fxRates ?? []).map((r) => ({ ...r, adAccountId: s.adAccountId, createdAt: new Date(r.createdAt) }));
    const c = convertSpend(s.spendAcct, s.date, s.adAccountId, hist, rows);
    const v = convertSpend(s.purchaseValueAcct, s.date, s.adAccountId, hist, rows);
    return {
      adAccountId: s.adAccountId,
      date: s.date,
      campaignId: s.campaignId,
      adsetId: s.adsetId,
      adId: s.adId,
      dzd: c.dzd,
      currency: c.currency,
      amountAcct: s.spendAcct,
      status: c.status,
      metaPurchases: s.purchases,
      metaValueDzd: v.dzd,
    };
  });
}

// ------------------------------------------------------------ breakdowns

interface Row {
  key: string;
  name: string | null;
  submitted: number;
  delivered: number;
  rto: number;
  open: number;
  revenue: number;
  costs: number;
  contribution: number;
  incompleteOrders: number;
  spendDzd: number;
  spendIncomplete: boolean;
  metaPurchases: number;
}
const emptyRow = (key: string, name: string | null): Row => ({ key, name, submitted: 0, delivered: 0, rto: 0, open: 0, revenue: 0, costs: 0, contribution: 0, incompleteOrders: 0, spendDzd: 0, spendIncomplete: false, metaPurchases: 0 });

function addOrder(r: Row, e: OrderEcon, share = 1) {
  r.submitted += share;
  if (e.group === "delivered") r.delivered += share;
  if (e.group === "rto") r.rto += share;
  if (e.group === "open") r.open += share;
  r.revenue += Math.round(e.revenue * share);
  r.costs += Math.round(e.costsKnown * share);
  if (e.contribution === null) r.incompleteOrders += share;
  else r.contribution += Math.round(e.contribution * share);
}

const finishRow = (r: Row) => ({
  ...r,
  cpaSubmitted: r.spendIncomplete ? null : div(r.spendDzd, r.submitted),
  cpaDelivered: r.spendIncomplete ? null : div(r.spendDzd, r.delivered),
  contributionAfterAds: r.spendIncomplete ? null : r.contribution - r.spendDzd,
  deliveryRate: div(r.delivered, r.delivered + r.rto),
});

/** Largest-remainder split of an integer across weights (deterministic). */
export function splitInt(total: number, weights: number[]): number[] {
  const w = sum(weights, (x) => x);
  if (w <= 0 || weights.length === 0) return weights.map((_, i) => (i === 0 ? total : 0));
  const raw = weights.map((x) => (total * x) / w);
  const out = raw.map((x) => Math.floor(x));
  let rest = total - sum(out, (x) => x);
  const order = raw.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; rest > 0 && k < order.length; k++, rest--) out[order[k][1]]++;
  return out;
}

// ------------------------------------------------------------ main

export function computeFinance(ds: FinanceDataset, config: FinanceConfig) {
  const fees: FeeEntryIn[] = ds.feeSchedule.map((f) => ({ ...f, validFrom: new Date(f.validFrom) }));
  const orders = [...ds.orders].sort((a, b) => a.number.localeCompare(b.number));
  const econ = orders.map((o) => orderEconomics(o, fees));
  const by = (g: Group) => econ.filter((e) => e.group === g);
  const delivered = by("delivered");
  const rto = by("rto");
  const resolved = [...delivered, ...rto];
  const asOf = Date.parse(ds.asOf);

  // ---- counts & rates
  const reached = (o: DsOrder, s: string) => o.reached.includes(s as never) || o.status === s;
  const counts = {
    submitted: orders.length,
    confirmed: orders.filter((o) => reached(o, "confirmed")).length,
    shipped: orders.filter((o) => reached(o, "shipped")).length,
    delivered: delivered.length,
    rto: rto.length,
    cancelled: by("cancelled").length,
    open: by("open").length,
  };
  const openShipped = orders.filter((o) => groupOf(o.status) === "open" && reached(o, "shipped")).length;
  const youngest = orders.length ? Math.min(...orders.map((o) => (asOf - Date.parse(o.placedAt)) / DAY)) : 0;
  const maturity = {
    openShipped,
    openShare: div(openShipped, counts.shipped) ?? 0,
    youngestOrderAgeDays: Math.floor(youngest),
    mature: counts.shipped > 0 && (div(openShipped, counts.shipped) ?? 0) <= config.maxOpenShare && youngest >= config.maturityDays,
  };

  // ---- revenue & costs
  const deliveredRevenue = sum(delivered, (e) => e.revenue);
  const fig = (amount: number, basis: Basis, missingCount = 0): Figure => (missingCount ? { amount, basis, missingCount } : { amount, basis });
  const productMissing = delivered.filter((e) => e.productCost === null).length;
  const rtoMissing = rto.filter((e) => e.rtoFee === null).length;
  const rtoBases = new Set(rto.filter((e) => e.rtoFeeBasis).map((e) => e.rtoFeeBasis));
  const costs = {
    product: fig(sum(resolved, (e) => e.productCost ?? 0), productMissing ? "missing" : "actual", productMissing),
    packaging: fig(sum(resolved, (e) => e.packaging), "actual"),
    handling: fig(sum(resolved, (e) => e.handling), "actual"),
    other: fig(sum([...resolved, ...by("cancelled")], (e) => e.otherCost), "actual"),
    courierCharges: fig(sum([...resolved, ...by("cancelled")], (e) => e.courierCharges), "actual"),
    rtoFees: fig(sum(rto, (e) => e.rtoFee ?? 0), rtoMissing ? "missing" : rtoBases.size > 1 ? "mixed" : ((rtoBases.values().next().value as Basis | undefined) ?? "actual"), rtoMissing),
    transferShortfall: fig(sum(delivered, (e) => e.transferShortfall), "actual"),
  };
  const contributionKnown = econ.filter((e) => e.contribution !== null && e.group !== "open");
  const incompleteOrders = econ.filter((e) => e.group !== "open" && e.contribution === null);
  const contribution = sum(contributionKnown, (e) => e.contribution!);

  // ---- ad spend
  const spend = convertAllSpend(ds);
  const spendDzd = sum(spend, (s) => s.dzd ?? 0);
  const spendMissing = spend.filter((s) => s.dzd === null && Number(s.amountAcct) !== 0);
  const spendComplete = spendMissing.length === 0;
  const byCurrency: Record<string, string> = {};
  for (const s of spend) {
    const k = s.currency ?? "?";
    byCurrency[k] = (Number(byCurrency[k] ?? 0) + Number(s.amountAcct)).toFixed(4);
  }
  const metaPurchases = sum(spend, (s) => s.metaPurchases);
  const metaValueDzd = sum(spend, (s) => s.metaValueDzd ?? 0);

  // ---- KPIs
  const cpa = {
    submitted: spendComplete ? div(spendDzd, counts.submitted) : null,
    delivered: spendComplete ? div(spendDzd, counts.delivered) : null,
  };
  const resolvedSubmitted = counts.delivered + counts.rto + counts.cancelled;
  const breakEven = {
    /** Max ad cost per SUBMITTED order before losing money (resolved orders). */
    cpaPerSubmitted: incompleteOrders.length ? null : div(contribution, resolvedSubmitted),
    /** Max ad cost per DELIVERED order. */
    cpaPerDelivered: incompleteOrders.length ? null : div(contribution, counts.delivered),
    /** Backend ROAS needed to break even (delivered revenue / contribution). */
    roasBackend: incompleteOrders.length || contribution <= 0 ? null : deliveredRevenue / contribution,
    /** Meta-reported ROAS needed to break even, given the same contribution. */
    roasMeta: incompleteOrders.length || contribution <= 0 || !spendComplete ? null : metaValueDzd / contribution,
  };

  // ---- breakdowns
  const names = ds.entityNames;
  const byProduct = new Map<string, Row>();
  const byCampaign = new Map<string, Row>();
  const byAdset = new Map<string, Row>();
  const byAd = new Map<string, Row>();
  const byDay = new Map<string, Row>();
  const get = (m: Map<string, Row>, k: string, n: string | null) => (m.has(k) ? m.get(k)! : (m.set(k, emptyRow(k, n)), m.get(k)!));
  const UNATTR = "non_attribue";
  orders.forEach((o, i) => {
    const e = econ[i];
    addOrder(get(byDay, o.placedDay, null), e);
    const a = o.attribution;
    addOrder(get(byCampaign, a?.campaignId ?? UNATTR, a?.campaignId ? (names.campaigns[a.campaignId] ?? null) : "Non attribué"), e);
    addOrder(get(byAdset, a?.adsetId ?? UNATTR, a?.adsetId ? (names.adsets[a.adsetId] ?? null) : "Non attribué"), e);
    addOrder(get(byAd, a?.adId ?? UNATTR, a?.adId ? (names.ads[a.adId] ?? null) : "Non attribué"), e);
    // products: split order-level amounts by line value (largest remainder)
    const weights = o.items.map((it) => it.lineTotal);
    const rev = splitInt(e.revenue, weights);
    const cst = splitInt(e.costsKnown, weights);
    o.items.forEach((it, j) => {
      const r = get(byProduct, it.productId ?? it.slug, names.products[it.productId ?? ""] ?? it.name);
      r.submitted += 1;
      if (e.group === "delivered") r.delivered += 1;
      if (e.group === "rto") r.rto += 1;
      if (e.group === "open") r.open += 1;
      r.revenue += rev[j];
      r.costs += cst[j];
      if (e.contribution === null) r.incompleteOrders += 1;
      else r.contribution += rev[j] - cst[j];
    });
  });
  for (const s of spend) {
    for (const [m, k, n] of [
      [byCampaign, s.campaignId, names.campaigns[s.campaignId] ?? null],
      [byAdset, s.adsetId, names.adsets[s.adsetId] ?? null],
      [byAd, s.adId, names.ads[s.adId] ?? null],
    ] as const) {
      const r = get(m, k, n);
      r.spendDzd += s.dzd ?? 0;
      if (s.dzd === null && Number(s.amountAcct) !== 0) r.spendIncomplete = true;
      r.metaPurchases += s.metaPurchases;
    }
  }
  const sorted = (m: Map<string, Row>) => [...m.values()].sort((a, b) => b.spendDzd - a.spendDzd || b.revenue - a.revenue || a.key.localeCompare(b.key)).map(finishRow);

  // ---- expenses & net profit (explicit request only)
  const expenses = ds.expenses.filter((x) => x.date >= ds.period.from && x.date <= ds.period.to);
  const expensesTotal = sum(expenses, (x) => x.amount);
  const netProfit = config.includeNetProfit
    ? {
        contribution,
        adSpend: spendDzd,
        expenses: expensesTotal,
        amount: contribution - spendDzd - expensesTotal,
        complete: spendComplete && incompleteOrders.length === 0,
      }
    : null;

  // ---- completeness
  const issues: Issue[] = [];
  const add = (code: string, severity: Issue["severity"], message: string, list: string[]) => {
    if (list.length) issues.push({ code, severity, message, count: list.length, examples: [...list].sort().slice(0, 10) });
  };
  add("missing_product_cost", "blocking", "Commandes livrées sans coût d’achat connu (exclues de la marge)", delivered.filter((e) => e.productCost === null).map((e) => e.number));
  add("missing_rto_fee", "blocking", "Retours sans frais de retour connus (exclus de la marge)", rto.filter((e) => e.rtoFee === null).map((e) => e.number));
  add(
    "missing_fx_rate",
    "blocking",
    "Dépenses publicitaires sans taux de change ou sans devise configurée (non converties en DA)",
    [...new Set(spendMissing.map((s) => `${ds.adAccounts.find((a) => a.id === s.adAccountId)?.metaAccountId ?? s.adAccountId} ${s.date}${s.currency ? ` ${s.currency}` : " (devise non configurée)"}`))],
  );
  add("courier_status_review", "warning", "Commandes avec des statuts transporteur à vérifier (non mappés ou refusés)", orders.filter((o) => o.courierIssues > 0).map((o) => o.number));
  add("unverified_values", "warning", "Valeurs transporteur non vérifiées utilisées (estimations ou frais sans justificatif vérifié)", econ.filter((e) => e.unverified).map((e) => e.number));
  add("packaging_unset", "warning", "Coût d’emballage ou de préparation non renseigné (compté 0)", econ.filter((e) => e.warnings.some((w) => w.startsWith("Coût d’emballage"))).map((e) => e.number));
  add("zero_shipping_fee", "warning", "Commandes livrées avec frais de livraison client à 0", econ.filter((e) => e.warnings.some((w) => w.startsWith("Frais de livraison client"))).map((e) => e.number));
  add("transfer_above_expected", "warning", "Versements supérieurs au montant attendu", econ.filter((e) => e.warnings.some((w) => w.startsWith("Versement supérieur"))).map((e) => e.number));
  add("awaiting_transfer", "info", "Commandes livrées en attente de versement", orders.filter((o) => o.status === "delivered" && (o.settlementStatus === "awaiting_transfer" || o.settlementStatus === "partially_settled")).map((o) => o.number));
  if (!maturity.mature && counts.shipped > 0) {
    issues.push({ code: "immature_cohort", severity: "warning", message: `Cohorte non mature : ${openShipped} colis encore en cours ou commandes de moins de ${config.maturityDays} jours — taux et marges provisoires`, count: openShipped, examples: [] });
  }
  const tzs = ds.adAccounts.filter((a) => a.timezone && a.timezone !== ds.period.timezone).map((a) => `${a.metaAccountId} (${a.timezone})`);
  add("timezone_mismatch", "warning", `Fuseau horaire du compte publicitaire différent de ${ds.period.timezone} : jointures par jour approximatives`, tzs);
  const complete = !issues.some((i) => i.severity === "blocking");

  // ---- trace (French, reproducible)
  const trace: TraceStep[] = [
    { label: "Commandes soumises (cohorte)", formula: "commandes passées sur la période", values: { periode: `${ds.period.from} → ${ds.period.to}` }, result: counts.submitted },
    { label: "Valeur soumise (non comptée en chiffre d’affaires)", formula: "Σ (sous-total − remise) des commandes soumises", values: {}, result: sum(econ, (e) => e.submittedValue) },
    { label: "Chiffre d’affaires livré", formula: "Σ (sous-total − remise) des commandes livrées — frais de livraison client exclus (conservés par le transporteur)", values: { livrees: counts.delivered }, result: deliveredRevenue },
    {
      label: "Coûts des commandes livrées et retournées",
      formula: "achat (figé à la confirmation, hors retours) + emballage + préparation + frais transporteur réels + frais de retour + écarts de versement",
      values: {
        achat: costs.product.amount,
        emballage: costs.packaging.amount,
        preparation: costs.handling.amount,
        autres: costs.other.amount,
        fraisTransporteur: costs.courierCharges.amount,
        fraisRetour: costs.rtoFees.amount,
        ecartsVersement: costs.transferShortfall.amount,
      },
      result: sum(contributionKnown, (e) => e.costsKnown),
    },
    { label: "Marge sur coûts variables", formula: "Σ (chiffre d’affaires − coûts) des commandes dont tous les coûts sont connus", values: { commandesIncompletes: incompleteOrders.length }, result: contribution },
    { label: "Dépenses publicitaires (DA)", formula: "Σ dépense du jour × taux saisi du compte (en vigueur ce jour-là)", values: { lignesNonConverties: spendMissing.length }, result: spendComplete ? spendDzd : null },
    { label: "CPA par commande soumise", formula: "dépenses / commandes soumises", values: { depenses: spendComplete ? spendDzd : null, soumises: counts.submitted }, result: cpa.submitted },
    { label: "CPA par commande livrée", formula: "dépenses / commandes livrées", values: { depenses: spendComplete ? spendDzd : null, livrees: counts.delivered }, result: cpa.delivered },
    { label: "CPA seuil de rentabilité (par commande soumise)", formula: "marge / (livrées + retours + annulées)", values: { marge: contribution, resolues: resolvedSubmitted }, result: breakEven.cpaPerSubmitted },
    { label: "Taux de livraison", formula: "livrées / (livrées + retours)", values: { livrees: counts.delivered, retours: counts.rto }, result: div(counts.delivered, counts.delivered + counts.rto) },
  ];
  if (netProfit) {
    trace.push({
      label: "Bénéfice net",
      formula: "marge sur coûts variables − dépenses publicitaires − autres dépenses de la période",
      values: { marge: contribution, publicite: spendDzd, autresDepenses: expensesTotal },
      result: netProfit.amount,
    });
  }

  return {
    engineVersion: FINANCE_ENGINE_VERSION,
    period: ds.period,
    asOf: ds.asOf,
    complete,
    counts,
    maturity,
    revenue: {
      submittedValue: sum(econ, (e) => e.submittedValue),
      deliveredRevenue,
      cashReceived: sum(orders, (o) => o.allocated),
      awaitingTransfer: sum(delivered.filter((e) => orders.find((o) => o.number === e.number)!.settlementStatus !== "settled"), (e) => Math.max(0, e.revenue - e.allocated)),
      /** customer shipping fees of delivered orders: retained by the courier, NOT revenue */
      courierRetainedShipping: sum(orders.filter((o) => o.status === "delivered"), (o) => o.shippingFee),
    },
    costs,
    contribution: {
      amount: contribution,
      margin: div(contribution, sum(contributionKnown.filter((e) => e.group === "delivered"), (e) => e.revenue)),
      perDeliveredOrder: div(contribution, counts.delivered),
      incompleteOrders: incompleteOrders.length,
    },
    adSpend: { dzd: spendComplete ? spendDzd : null, knownDzd: spendDzd, complete: spendComplete, byCurrency, missingLines: spendMissing.length },
    rates: {
      confirmation: div(counts.confirmed, counts.submitted),
      cancellation: div(counts.cancelled, counts.submitted),
      delivery: div(counts.delivered, counts.delivered + counts.rto),
      rto: div(counts.rto, counts.delivered + counts.rto),
    },
    cpa,
    breakEven,
    metaReported: { purchases: metaPurchases, purchaseValueDzd: spendComplete ? metaValueDzd : null, roas: spendComplete ? div(metaValueDzd, spendDzd) : null },
    netProfit,
    breakdowns: { byProduct: sorted(byProduct), byCampaign: sorted(byCampaign), byAdset: sorted(byAdset), byAd: sorted(byAd), byDay: [...byDay.values()].sort((a, b) => a.key.localeCompare(b.key)).map(finishRow) },
    orders: econ,
    issues,
    trace,
  };
}

export type FinanceResult = ReturnType<typeof computeFinance>;
