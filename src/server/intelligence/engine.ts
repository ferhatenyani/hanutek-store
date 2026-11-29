import { computeFinance } from "../finance/engine/compute";
import { DEFAULT_FINANCE_CONFIG } from "../finance/engine/types";
import { convertSpend, type CurrencyPeriod, type FxRow } from "../finance/fx";
import { cpaInterval, relChange, robustZ, round, theilSen, twoProportion, wilson, Z, type Interval } from "./stats";
import { INTELLIGENCE_ENGINE_VERSION, type Confidence, type IdDaily, type IntelDataset, type Priority, type Recommendation } from "./types";

/*
 * PURE deterministic intelligence engine. Same dataset → same analyses and
 * the same recommendations (sorted, no clock, no randomness, own number
 * formatting — independent of the runtime's ICU data).
 *
 * Principles:
 *  - every conclusion passes reliability gates first; otherwise the result is
 *    "insufficient" and the recommendation is to wait for more data;
 *  - a statistically supported change is a CONFIRMED finding; any cause
 *    offered for it is a POSSIBLE explanation (correlation ≠ causation);
 *  - Meta-attributed numbers are never presented as backend results.
 */

// ------------------------------------------------------------ French formatting (deterministic)

const NNBSP = " ";
const group = (s: string) => s.replace(/\B(?=(\d{3})+(?!\d))/g, NNBSP);
export const fmtDa = (n: number | null) => (n === null ? "n.d." : `${n < 0 ? "−" : ""}${group(String(Math.round(Math.abs(n))))} DA`);
export const fmtPct = (x: number | null, d = 1) => (x === null ? "n.d." : `${(x * 100).toFixed(d).replace(".", ",")} %`);
export const fmtNum = (x: number | null, d = 0) => (x === null ? "n.d." : group(x.toFixed(d).split(".")[0]) + (d > 0 ? "," + x.toFixed(d).split(".")[1] : ""));

// ------------------------------------------------------------ dates (ISO strings, UTC arithmetic)

export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000) + 1;
const algiersDay = (iso: string) => new Date(Date.parse(iso) + 3_600_000).toISOString().slice(0, 10);

// ------------------------------------------------------------ aggregation

export interface Sums {
  days: number;
  spendAcct: number;
  spendDzd: number | null;
  impressions: number;
  reach: number;
  clicks: number;
  linkClicks: number;
  landingPageViews: number;
  addToCart: number;
  initiateCheckout: number;
  purchases: number;
}

function makeConverter(ds: IntelDataset) {
  const acc = new Map(ds.finance.adAccounts.map((a) => [a.id, a]));
  return (r: IdDaily) => {
    const a = acc.get(r.adAccountId);
    const hist: CurrencyPeriod[] = (a?.currencyHistory ?? []).map((h) => ({ currency: h.currency, effectiveFrom: h.effectiveFrom, createdAt: new Date(h.createdAt) }));
    const rows: FxRow[] = (a?.fxRates ?? []).map((x) => ({ ...x, adAccountId: r.adAccountId, createdAt: new Date(x.createdAt) }));
    return convertSpend(r.spendAcct, r.date, r.adAccountId, hist, rows).dzd;
  };
}

function sumRows(rows: IdDaily[], toDzd: (r: IdDaily) => number | null): Sums {
  let spendDzd: number | null = 0;
  const s: Sums = { days: new Set(rows.map((r) => r.date)).size, spendAcct: 0, spendDzd: 0, impressions: 0, reach: 0, clicks: 0, linkClicks: 0, landingPageViews: 0, addToCart: 0, initiateCheckout: 0, purchases: 0 };
  for (const r of rows) {
    s.spendAcct += Number(r.spendAcct);
    const dz = Number(r.spendAcct) === 0 ? 0 : toDzd(r);
    spendDzd = spendDzd === null || dz === null ? null : spendDzd + dz;
    s.impressions += r.impressions;
    s.reach += r.reach ?? 0;
    s.clicks += r.clicks;
    s.linkClicks += r.linkClicks;
    s.landingPageViews += r.landingPageViews;
    s.addToCart += r.addToCart;
    s.initiateCheckout += r.initiateCheckout;
    s.purchases += r.purchases;
  }
  s.spendDzd = spendDzd;
  return s;
}

const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
const rates = (s: Sums) => ({
  ctr: ratio(s.clicks, s.impressions),
  cpm: s.impressions > 0 && s.spendDzd !== null ? (s.spendDzd / s.impressions) * 1000 : null,
  frequency: ratio(s.impressions, s.reach),
  lpvRate: ratio(s.landingPageViews, s.linkClicks),
  atcRate: ratio(s.addToCart, s.landingPageViews || s.linkClicks),
  checkoutRate: ratio(s.initiateCheckout, s.addToCart),
  purchaseRate: ratio(s.purchases, s.initiateCheckout),
  cvr: ratio(s.purchases, s.linkClicks),
});

// ------------------------------------------------------------ analysis per ad

export interface AdAnalysis {
  adId: string;
  name: string | null;
  adsetId: string;
  campaignId: string;
  cur: Sums;
  prev: Sums;
  rates: ReturnType<typeof rates>;
  prevRates: ReturnType<typeof rates>;
  gatesOk: boolean;
  unmet: string[];
  cpa: Interval;
  prevCpa: Interval;
  ctrTest: ReturnType<typeof twoProportion>;
  cvrTest: ReturnType<typeof twoProportion>;
  fatigue: { windows: { from: string; frequency: number | null; ctr: number | null; cpm: number | null }[]; flagged: boolean };
  anomalies: { metric: string; day: string; value: number; z: number }[];
  ctrTrend: number | null;
  backend: { submitted: number; delivered: number; rto: number; cpaDelivered: number | null } | null;
}

export function computeIntelligence(ds: IntelDataset) {
  const S = ds.settings;
  const z = Z[S.confidence];
  const finance = computeFinance(ds.finance, { ...DEFAULT_FINANCE_CONFIG, includeNetProfit: false });
  const breakEven = finance.breakEven.cpaPerSubmitted;
  const breakEvenDelivered = finance.breakEven.cpaPerDelivered;
  const toDzd = makeConverter(ds);

  const asOfDay = algiersDay(ds.asOf);
  const matureTo = [ds.period.to, addDays(asOfDay, -S.attributionDelayDays)].sort()[0];
  const curWindow = { from: ds.period.from, to: matureTo };
  const immatureDays = matureTo < ds.period.to ? daysBetween(addDays(matureTo, 1), ds.period.to) : 0;
  const inRange = (r: IdDaily, from: string, to: string) => r.date >= from && r.date <= to;
  const daily = [...ds.daily].sort((a, b) => a.date.localeCompare(b.date) || a.adId.localeCompare(b.adId));

  const freshnessAge = ds.freshness.metaInsights ? (Date.parse(ds.asOf) - Date.parse(ds.freshness.metaInsights)) / 3_600_000 : null;
  const stale = freshnessAge === null || freshnessAge > S.maxDataAgeHours;

  const adIds = [...new Set(daily.map((r) => r.adId))].sort();
  const adMeta = new Map(ds.entities.ads.map((a) => [a.id, a]));
  const byAdBackend = new Map(finance.breakdowns.byAd.map((r) => [r.key, r]));

  const analyses: AdAnalysis[] = adIds.map((adId) => {
    const rowsAll = daily.filter((r) => r.adId === adId);
    const first = rowsAll[0];
    const cur = sumRows(rowsAll.filter((r) => curWindow.from <= curWindow.to && inRange(r, curWindow.from, curWindow.to)), toDzd);
    const prev = sumRows(rowsAll.filter((r) => inRange(r, ds.period.compareFrom, ds.period.compareTo)), toDzd);
    const unmet: string[] = [];
    if (cur.impressions < S.minImpressions) unmet.push(`Impressions insuffisantes (${fmtNum(cur.impressions)} < ${fmtNum(S.minImpressions)})`);
    if (cur.clicks < S.minClicks) unmet.push(`Clics insuffisants (${fmtNum(cur.clicks)} < ${fmtNum(S.minClicks)})`);
    if (cur.purchases < S.minConversions) unmet.push(`Achats attribués par Meta insuffisants (${fmtNum(cur.purchases)} < ${fmtNum(S.minConversions)})`);
    if (cur.spendDzd === null) unmet.push("Dépense non convertible en DA (taux de change manquant)");
    else if (cur.spendDzd < S.minSpendDzd) unmet.push(`Dépense insuffisante (${fmtDa(cur.spendDzd)} < ${fmtDa(S.minSpendDzd)})`);

    // fatigue: three consecutive 7-day windows ending at the last mature day
    const windows = [2, 1, 0].map((k) => {
      const to = addDays(matureTo, -7 * k);
      const from = addDays(to, -6);
      const s = sumRows(rowsAll.filter((r) => inRange(r, from, to)), toDzd);
      const rt = rates(s);
      return { from, frequency: s.impressions >= S.minImpressions ? round(rt.frequency) : null, ctr: s.impressions >= S.minImpressions ? round(rt.ctr, 6) : null, cpm: s.impressions >= S.minImpressions ? round(rt.cpm, 2) : null };
    });
    const f = windows.map((w) => w.frequency);
    const c = windows.map((w) => w.ctr);
    const fatigue = {
      windows,
      flagged:
        f.every((x) => x !== null) &&
        c.every((x) => x !== null) &&
        f[2]! >= S.fatigueFrequency &&
        f[0]! < f[1]! &&
        f[1]! < f[2]! &&
        c[0]! > c[1]! &&
        c[1]! > c[2]!,
    };

    // anomalies on the last mature day vs the history before it
    const histFrom = addDays(matureTo, -S.historyDays);
    const lastDay = rowsAll.filter((r) => r.date === matureTo);
    const hist = rowsAll.filter((r) => r.date >= histFrom && r.date < matureTo);
    const anomalies: AdAnalysis["anomalies"] = [];
    if (lastDay.length) {
      const L = sumRows(lastDay, toDzd);
      const byDate = (m: (s: Sums) => number | null) => {
        const days = [...new Set(hist.map((r) => r.date))];
        return days.map((d) => m(sumRows(hist.filter((r) => r.date === d), toDzd))).filter((x): x is number => x !== null);
      };
      const check = (metric: string, m: (s: Sums) => number | null) => {
        const v = m(L);
        if (v === null) return;
        const zz = robustZ(byDate(m), v);
        if (zz !== null && Math.abs(zz) >= S.anomalyZ) anomalies.push({ metric, day: matureTo, value: round(v, 6)!, z: round(zz, 2)! });
      };
      check("depense", (s) => s.spendAcct);
      check("ctr", (s) => (s.impressions >= 100 ? ratio(s.clicks, s.impressions) : null));
      check("achats", (s) => s.purchases);
    }
    const dates = [...new Set(rowsAll.filter((r) => r.date >= histFrom && r.date <= matureTo).map((r) => r.date))];
    const ctrSeries = dates.map((d) => {
      const s = sumRows(rowsAll.filter((r) => r.date === d), toDzd);
      return s.impressions >= 100 ? ratio(s.clicks, s.impressions) : null;
    });
    const be = byAdBackend.get(adId);
    return {
      adId,
      name: adMeta.get(adId)?.name ?? null,
      adsetId: first.adsetId,
      campaignId: first.campaignId,
      cur,
      prev,
      rates: rates(cur),
      prevRates: rates(prev),
      gatesOk: unmet.length === 0,
      unmet,
      cpa: cur.spendDzd === null ? { estimate: null, low: null, high: null } : cpaInterval(cur.spendDzd, cur.purchases, z),
      prevCpa: prev.spendDzd === null ? { estimate: null, low: null, high: null } : cpaInterval(prev.spendDzd, prev.purchases, z),
      ctrTest: twoProportion(cur.clicks, cur.impressions, prev.clicks, prev.impressions),
      cvrTest: twoProportion(cur.purchases, cur.linkClicks, prev.purchases, prev.linkClicks),
      fatigue,
      anomalies,
      ctrTrend: round(theilSen(ctrSeries), 8),
      backend: be ? { submitted: be.submitted, delivered: be.delivered, rto: be.rto, cpaDelivered: be.cpaDelivered } : null,
    };
  });

  // ad-set budget utilisation (current mature window)
  const utilisation = ds.entities.adsets
    .map((s) => {
      const spend = sumRows(daily.filter((r) => r.adsetId === s.id && inRange(r, curWindow.from, curWindow.to)), toDzd).spendAcct;
      const days = curWindow.from <= curWindow.to ? daysBetween(curWindow.from, curWindow.to) : 0;
      const budget = s.dailyBudgetAcct ? Number(s.dailyBudgetAcct) * days : null;
      return { adsetId: s.id, name: s.name, spendAcct: round(spend, 4), budgetAcct: budget, utilisation: budget ? round(spend / budget, 4) : null };
    })
    .sort((a, b) => a.adsetId.localeCompare(b.adsetId));

  // ------------------------------------------------------------ recommendations
  const recs: Recommendation[] = [];
  const cmp = { current: `${curWindow.from} → ${curWindow.to}`, previous: `${ds.period.compareFrom} → ${ds.period.compareTo}` };
  const baseLimits: string[] = [];
  if (immatureDays > 0) baseLimits.push(`Les ${immatureDays} derniers jours sont exclus des conclusions (attribution Meta encore en cours).`);
  if (!finance.maturity.mature) baseLimits.push("Cohorte de commandes non mature : taux de livraison et marges provisoires.");
  if (!finance.complete) baseLimits.push("Données financières incomplètes (voir les points bloquants du calcul financier).");
  baseLimits.push("Les achats et le ROAS Meta sont attribués par Meta : ils ne remplacent pas les commandes réelles.");
  const push = (r: Omit<Recommendation, "limitations" | "comparison"> & { limitations?: string[]; comparison?: Recommendation["comparison"] }) =>
    recs.push({ comparison: cmp, ...r, limitations: [...(r.limitations ?? []), ...baseLimits] });

  if (!ds.freshness.metaConfigured) {
    push({
      type: "meta_not_configured",
      entityLevel: "account",
      entityId: null,
      entityName: null,
      priority: "high",
      confidence: "insufficient",
      findingKind: "confirmed",
      title: "Intégration Meta non configurée",
      reasoning: "Aucun jeton Meta n’est enregistré : aucune donnée publicitaire ne peut être analysée.",
      nextStep: "Enregistrer le jeton d’utilisateur système (Paramètres → Intégrations → Meta), puis lancer une synchronisation.",
      metrics: {},
      calculation: [],
      missing: ["Données publicitaires Meta"],
    });
  } else if (stale) {
    push({
      type: "data_stale",
      entityLevel: "account",
      entityId: null,
      entityName: null,
      priority: "high",
      confidence: "insufficient",
      findingKind: "confirmed",
      title: "Données Meta non à jour",
      reasoning: `Dernière synchronisation réussie des performances : ${ds.freshness.metaInsights ?? "jamais"}. Au-delà de ${S.maxDataAgeHours} h, les conclusions ne sont pas fiables.`,
      nextStep: "Relancer la synchronisation Meta et vérifier le journal des synchronisations.",
      metrics: { ageHeures: freshnessAge === null ? null : round(freshnessAge, 1) },
      calculation: [{ formula: "âge = maintenant − dernière synchronisation réussie", values: { seuilHeures: S.maxDataAgeHours } }],
      missing: [],
    });
  }
  if (finance.issues.some((i) => i.code === "missing_fx_rate")) {
    push({
      type: "missing_fx",
      entityLevel: "account",
      entityId: null,
      entityName: null,
      priority: "high",
      confidence: "insufficient",
      findingKind: "confirmed",
      title: "Taux de change manquant",
      reasoning: "Une partie des dépenses publicitaires ne peut pas être convertie en dinars : CPA, seuils et bénéfices sont incomplets.",
      nextStep: "Saisir le taux de change du compte publicitaire pour les dates concernées (Finances → Taux de change).",
      metrics: {},
      calculation: [],
      missing: finance.issues.find((i) => i.code === "missing_fx_rate")!.examples,
    });
  }

  // account level: COD confirmation / delivery and Meta vs backend divergence
  const resolved = finance.counts.delivered + finance.counts.rto;
  if (resolved >= S.minBackendOrders && finance.rates.delivery !== null && finance.rates.delivery < S.minDeliveryRate) {
    const w = wilson(finance.counts.delivered, resolved, z);
    push({
      type: "review_cod",
      entityLevel: "account",
      entityId: null,
      entityName: null,
      priority: "high",
      confidence: w.high !== null && w.high < S.minDeliveryRate ? (finance.maturity.mature ? "high" : "medium") : "low",
      findingKind: "confirmed",
      title: "Taux de livraison faible : vérifier la confirmation et la livraison COD",
      reasoning: `${fmtNum(finance.counts.delivered)} commandes livrées sur ${fmtNum(resolved)} résolues (${fmtPct(finance.rates.delivery)}, intervalle ${fmtPct(w.low)} – ${fmtPct(w.high)}), sous le seuil de ${fmtPct(S.minDeliveryRate)}. Les causes possibles (confirmation téléphonique, adresses, délais, qualité du trafic) ne sont pas établies par ces chiffres.`,
      nextStep: "Examiner les retours par motif (injoignable, commune erronée…) et par wilaya, et le processus d’appel de confirmation.",
      metrics: { livrees: finance.counts.delivered, retours: finance.counts.rto, tauxLivraison: round(finance.rates.delivery), intervalleBas: round(w.low), intervalleHaut: round(w.high) },
      calculation: [{ formula: "taux = livrées / (livrées + retours), intervalle de Wilson", values: { livrees: finance.counts.delivered, resolues: resolved, confiance: S.confidence } }],
      missing: [],
    });
  }
  if (finance.counts.submitted >= S.minBackendOrders && finance.rates.confirmation !== null && finance.rates.confirmation < S.minConfirmationRate) {
    push({
      type: "review_cod",
      entityLevel: "account",
      entityId: "confirmation",
      entityName: null,
      priority: "medium",
      confidence: finance.counts.submitted >= 4 * S.minBackendOrders ? "medium" : "low",
      findingKind: "confirmed",
      title: "Taux de confirmation faible",
      reasoning: `${fmtNum(finance.counts.confirmed)} commandes confirmées sur ${fmtNum(finance.counts.submitted)} soumises (${fmtPct(finance.rates.confirmation)}), sous le seuil de ${fmtPct(S.minConfirmationRate)}.`,
      nextStep: "Vérifier les délais et le script d’appel de confirmation, et la qualité des numéros saisis.",
      metrics: { confirmees: finance.counts.confirmed, soumises: finance.counts.submitted, tauxConfirmation: round(finance.rates.confirmation) },
      calculation: [{ formula: "confirmées / soumises", values: { confirmees: finance.counts.confirmed, soumises: finance.counts.submitted } }],
      missing: [],
    });
  }
  const metaPurchases = analyses.reduce((s, a) => s + a.cur.purchases, 0);
  const backendAttributed = finance.breakdowns.byAd.filter((r) => r.key !== "non_attribue").reduce((s, r) => s + r.submitted, 0);
  const divergence = backendAttributed > 0 ? relChange(metaPurchases, backendAttributed) : null;
  if (metaPurchases >= S.minConversions && backendAttributed >= S.minBackendOrders && divergence !== null && Math.abs(divergence) > S.divergenceTolerance) {
    push({
      type: "attribution_divergence",
      entityLevel: "account",
      entityId: null,
      entityName: null,
      priority: "medium",
      confidence: "medium",
      findingKind: "confirmed",
      title: "Écart entre les achats Meta et les commandes réelles",
      reasoning: `Meta attribue ${fmtNum(metaPurchases)} achats sur la période, contre ${fmtNum(backendAttributed)} commandes soumises attribuées par les paramètres d’URL (écart ${fmtPct(divergence)}). Explications possibles : fenêtres d’attribution, achats vus sans clic, paramètres d’URL manquants, refus de cookies.`,
      nextStep: "Vérifier les paramètres d’URL des publicités et le diagnostic de l’API Conversions ; juger la rentabilité sur les commandes réelles.",
      metrics: { achatsMeta: metaPurchases, commandesAttribuees: backendAttributed, ecart: round(divergence) },
      calculation: [{ formula: "écart = (achats Meta − commandes attribuées) / commandes attribuées", values: { achatsMeta: metaPurchases, commandesAttribuees: backendAttributed } }],
      missing: [],
    });
  }

  for (const a of analyses) {
    const ent = { entityLevel: "ad" as const, entityId: a.adId, entityName: a.name };
    const metrics = {
      depenseDa: a.cur.spendDzd,
      impressions: a.cur.impressions,
      clics: a.cur.clicks,
      achatsMeta: a.cur.purchases,
      cpaMetaDa: round(a.cpa.estimate, 0),
      cpaBasDa: round(a.cpa.low, 0),
      cpaHautDa: round(a.cpa.high, 0),
      seuilCpaDa: round(breakEven, 0),
      ctr: round(a.rates.ctr, 6),
      ctrPrecedent: round(a.prevRates.ctr, 6),
      commandesReelles: a.backend?.submitted ?? null,
      livreesReelles: a.backend?.delivered ?? null,
      cpaLivreDa: round(a.backend?.cpaDelivered ?? null, 0),
    };
    const cpaCalc = { formula: "CPA = dépense / achats attribués ; intervalle de Poisson (Garwood)", values: { depenseDa: a.cur.spendDzd, achats: a.cur.purchases, confiance: S.confidence } };

    if (!a.gatesOk) {
      if (a.cur.spendAcct > 0)
        push({
          ...ent,
          type: "wait_for_data",
          priority: "low",
          confidence: "insufficient",
          findingKind: "confirmed",
          title: "Attendre plus de données",
          reasoning: `Les seuils de fiabilité ne sont pas atteints : ${a.unmet.join(" ; ")}. Aucune conclusion n’est tirée sur cette publicité.`,
          nextStep: "Laisser la publicité accumuler des données, puis relancer l’analyse.",
          metrics,
          calculation: [cpaCalc],
          missing: a.unmet,
        });
      continue;
    }
    let concluded = false;
    if (breakEven === null) {
      push({
        ...ent,
        type: "wait_for_data",
        priority: "medium",
        confidence: "insufficient",
        findingKind: "confirmed",
        title: "Seuil de rentabilité inconnu",
        reasoning: "Les performances sont mesurables, mais le seuil de rentabilité ne peut pas être calculé (coûts, frais de retour ou taux de change manquants). Aucune décision de rentabilité n’est proposée.",
        nextStep: "Compléter les coûts produits, les frais de retour et les taux de change, puis relancer l’analyse.",
        metrics,
        calculation: [cpaCalc],
        missing: ["Seuil de rentabilité (CPA)"],
      });
    } else if (a.cpa.low !== null && a.cpa.low > breakEven) {
      const prevAbove = a.prevCpa.estimate !== null && a.prevCpa.estimate > breakEven;
      push({
        ...ent,
        type: "consider_pause",
        priority: "high",
        confidence: prevAbove ? "high" : "medium",
        findingKind: "confirmed",
        title: "Envisager de mettre cette publicité en pause",
        reasoning: `Même la borne basse du CPA (${fmtDa(a.cpa.low)}) dépasse le seuil de rentabilité par commande soumise (${fmtDa(breakEven)}).${prevAbove ? " C’était déjà le cas sur la période précédente." : " Ce n’était pas le cas sur la période précédente : confirmer sur une seconde période."}${a.fatigue.flagged ? " Une fatigue créative est possible (répétition en hausse, CTR en baisse)." : ""}`,
        nextStep: "Décision manuelle : mettre en pause ou modifier la création ; aucune action automatique n’est effectuée.",
        metrics,
        calculation: [cpaCalc, { formula: "condition : CPA bas > seuil de rentabilité", values: { cpaBas: round(a.cpa.low, 0), seuil: round(breakEven, 0) } }],
        missing: [],
      });
      concluded = true;
    } else if (a.cpa.high !== null && a.cpa.high < breakEven) {
      const backendOk = a.backend && a.backend.delivered >= S.minBackendOrders && breakEvenDelivered !== null && a.backend.cpaDelivered !== null && a.backend.cpaDelivered < breakEvenDelivered;
      const util = utilisation.find((u) => u.adsetId === a.adsetId)?.utilisation ?? null;
      const prevGood = a.prevCpa.high !== null && a.prevCpa.high < breakEven;
      if (backendOk && util !== null && util >= S.scalingUtilisation) {
        push({
          ...ent,
          type: "scaling_opportunity",
          priority: "medium",
          confidence: prevGood ? "high" : "medium",
          findingKind: "confirmed",
          title: "Opportunité potentielle d’augmentation du budget",
          reasoning: `Le CPA est sous le seuil de rentabilité même dans le pire cas (borne haute ${fmtDa(a.cpa.high)} < ${fmtDa(breakEven)}), le CPA des commandes livrées (${fmtDa(a.backend!.cpaDelivered)}) reste sous son seuil (${fmtDa(breakEvenDelivered)}) et l’ensemble de publicités consomme ${fmtPct(util)} de son budget.${prevGood ? "" : " À confirmer sur une seconde période."}`,
          nextStep: "Décision manuelle : augmenter progressivement le budget et surveiller le CPA ; aucune modification automatique n’est faite.",
          metrics: { ...metrics, utilisationBudget: util },
          calculation: [cpaCalc, { formula: "CPA haut < seuil ; CPA livré < seuil livré ; utilisation ≥ seuil", values: { cpaHaut: round(a.cpa.high, 0), seuil: round(breakEven, 0), utilisation: util, seuilUtilisation: S.scalingUtilisation } }],
          missing: [],
        });
      } else {
        push({
          ...ent,
          type: "test_further",
          priority: "medium",
          confidence: backendOk ? "medium" : "low",
          findingKind: "confirmed",
          title: "Publicité rentable à poursuivre",
          reasoning: `Le CPA reste sous le seuil de rentabilité dans le pire cas (${fmtDa(a.cpa.high)} < ${fmtDa(breakEven)}).${backendOk ? "" : " Les commandes réelles livrées sont encore trop peu nombreuses pour le confirmer."}`,
          nextStep: "Poursuivre la diffusion et vérifier sur les commandes livrées.",
          metrics,
          calculation: [cpaCalc],
          missing: backendOk ? [] : ["Commandes livrées attribuées en nombre suffisant"],
        });
      }
      concluded = true;
    } else if (a.cpa.estimate !== null && a.cpa.estimate < breakEven) {
      push({
        ...ent,
        type: "test_further",
        priority: "low",
        confidence: "low",
        findingKind: "possible_explanation",
        title: "Résultat prometteur mais non confirmé",
        reasoning: `Le CPA observé (${fmtDa(a.cpa.estimate)}) est sous le seuil (${fmtDa(breakEven)}), mais l’intervalle (${fmtDa(a.cpa.low)} – ${fmtDa(a.cpa.high)}) le franchit : l’amélioration peut venir d’un petit échantillon.`,
        nextStep: "Continuer le test sans conclure ; relancer l’analyse avec plus de données.",
        metrics,
        calculation: [cpaCalc],
        missing: ["Échantillon plus large"],
      });
      concluded = true;
    }

    // conversion / landing / checkout diagnostics (confirmed change, possible causes)
    const sig = (t: { p: number | null; diff: number | null }) => t.p !== null && t.p < 1 - S.confidence;
    const cvrDrop = relChange(a.rates.cvr, a.prevRates.cvr);
    if (sig(a.cvrTest) && cvrDrop !== null && cvrDrop <= -S.materialChange && !(sig(a.ctrTest) && (a.ctrTest.diff ?? 0) < 0)) {
      push({
        ...ent,
        type: "investigate_conversion",
        priority: "medium",
        confidence: "medium",
        findingKind: "confirmed",
        title: "Baisse significative de la conversion",
        reasoning: `Le taux d’achat par clic est passé de ${fmtPct(a.prevRates.cvr, 2)} à ${fmtPct(a.rates.cvr, 2)} (p = ${fmtNum(a.cvrTest.p, 3)}) alors que le CTR ne baisse pas significativement. Causes possibles (page produit, prix, stock, formulaire) : à vérifier, non établies.`,
        nextStep: "Examiner l’entonnoir : pages vues, ajouts au panier, débuts de commande, et l’expérience mobile du formulaire.",
        metrics: { ...metrics, cvr: round(a.rates.cvr, 6), cvrPrecedent: round(a.prevRates.cvr, 6), p: round(a.cvrTest.p, 4) },
        calculation: [{ formula: "test z de deux proportions (achats / clics sur lien)", values: { z: round(a.cvrTest.z, 3), p: round(a.cvrTest.p, 4) } }],
        missing: [],
      });
      concluded = true;
    }
    if (a.cur.linkClicks >= S.minClicks && a.rates.lpvRate !== null && a.rates.lpvRate < 0.6) {
      push({
        ...ent,
        type: "investigate_landing",
        priority: "medium",
        confidence: "medium",
        findingKind: "possible_explanation",
        title: "Beaucoup de clics sans chargement de la page",
        reasoning: `Seulement ${fmtPct(a.rates.lpvRate)} des clics sur lien aboutissent à une vue de page (${fmtNum(a.cur.landingPageViews)} / ${fmtNum(a.cur.linkClicks)}). Causes possibles : page lente, redirection, clics accidentels.`,
        nextStep: "Tester la vitesse de la page de destination sur mobile et vérifier l’URL de la publicité.",
        metrics: { ...metrics, tauxVuePage: round(a.rates.lpvRate, 4) },
        calculation: [{ formula: "vues de page de destination / clics sur lien", values: { vues: a.cur.landingPageViews, clics: a.cur.linkClicks } }],
        missing: [],
      });
      concluded = true;
    }
    if (a.cur.addToCart >= S.minConversions && a.rates.checkoutRate !== null && a.prevRates.checkoutRate !== null) {
      const t = twoProportion(a.cur.initiateCheckout, a.cur.addToCart, a.prev.initiateCheckout, a.prev.addToCart);
      const drop = relChange(a.rates.checkoutRate, a.prevRates.checkoutRate);
      if (sig(t) && drop !== null && drop <= -S.materialChange) {
        push({
          ...ent,
          type: "investigate_checkout",
          priority: "medium",
          confidence: "medium",
          findingKind: "confirmed",
          title: "Baisse du passage du panier à la commande",
          reasoning: `Le passage ajout au panier → début de commande est passé de ${fmtPct(a.prevRates.checkoutRate)} à ${fmtPct(a.rates.checkoutRate)} (p = ${fmtNum(t.p, 3)}). Causes possibles (frais, formulaire, confiance) à vérifier.`,
          nextStep: "Vérifier le panier et le formulaire de commande (erreurs, champs, affichage des frais).",
          metrics: { ...metrics, tauxCommande: round(a.rates.checkoutRate, 4), tauxCommandePrecedent: round(a.prevRates.checkoutRate, 4) },
          calculation: [{ formula: "test z (débuts de commande / ajouts au panier)", values: { z: round(t.z, 3), p: round(t.p, 4) } }],
          missing: [],
        });
        concluded = true;
      }
    }
    if (a.fatigue.flagged) {
      push({
        ...ent,
        type: "creative_fatigue",
        priority: "medium",
        confidence: "medium",
        findingKind: "possible_explanation",
        title: "Fatigue créative possible",
        reasoning: `Sur trois semaines consécutives, la répétition augmente (${a.fatigue.windows.map((w) => fmtNum(w.frequency, 2)).join(" → ")}) et le CTR baisse (${a.fatigue.windows.map((w) => fmtPct(w.ctr, 2)).join(" → ")}). C’est compatible avec une lassitude de l’audience, sans le prouver.`,
        nextStep: "Préparer une nouvelle création ou élargir l’audience, puis comparer.",
        metrics: { ...metrics, repetition: a.fatigue.windows[2].frequency },
        calculation: [{ formula: "répétition = impressions / couverture ; CTR = clics / impressions, par fenêtre de 7 jours", values: { seuilRepetition: S.fatigueFrequency } }],
        missing: [],
      });
      concluded = true;
    }
    for (const an of a.anomalies) {
      push({
        ...ent,
        type: "anomaly",
        priority: "medium",
        confidence: Math.abs(an.z) >= S.anomalyZ + 1.5 ? "high" : "medium",
        findingKind: "confirmed",
        title: `Variation inhabituelle : ${an.metric === "depense" ? "dépense" : an.metric === "ctr" ? "CTR" : "achats"}`,
        reasoning: `Le ${an.day}, la valeur (${an.metric === "ctr" ? fmtPct(an.value, 2) : fmtNum(an.value, an.metric === "depense" ? 2 : 0)}) s’écarte fortement de l’historique (z robuste = ${fmtNum(an.z, 1)}). La cause n’est pas établie par ce constat.`,
        nextStep: "Vérifier les modifications récentes (budget, création, audience) et l’état du suivi.",
        metrics: { ...metrics, zRobuste: an.z },
        calculation: [{ formula: "z robuste = (valeur − médiane) / (1,4826 × MAD) sur l’historique", values: { jours: S.historyDays, seuil: S.anomalyZ } }],
        missing: [],
      });
      concluded = true;
    }
    if (!concluded) {
      push({
        ...ent,
        type: "continue_monitoring",
        priority: "low",
        confidence: "medium",
        findingKind: "confirmed",
        title: "Continuer la surveillance",
        reasoning: "Les seuils de fiabilité sont atteints et aucun signal significatif n’est détecté.",
        nextStep: "Aucune action ; relancer l’analyse sur la prochaine période.",
        metrics,
        calculation: [cpaCalc],
        missing: [],
      });
    }
  }

  const prio: Record<Priority, number> = { high: 0, medium: 1, low: 2 };
  const lvl = (r: Recommendation) => (r.entityLevel === "account" ? 0 : 1);
  // priority first; account-wide issues (stale data, missing rates, COD) before per-ad findings
  recs.sort((x, y) => prio[x.priority] - prio[y.priority] || lvl(x) - lvl(y) || x.type.localeCompare(y.type) || (x.entityId ?? "").localeCompare(y.entityId ?? ""));

  return {
    engineVersion: INTELLIGENCE_ENGINE_VERSION,
    period: ds.period,
    window: { ...curWindow, immatureDays },
    asOf: ds.asOf,
    freshness: { ...ds.freshness, ageHours: freshnessAge === null ? null : round(freshnessAge, 1), stale },
    settings: S,
    finance,
    account: { metaPurchases, backendAttributed, divergence: round(divergence), spendDzd: analyses.every((a) => a.cur.spendDzd !== null) ? analyses.reduce((s, a) => s + (a.cur.spendDzd ?? 0), 0) : null },
    ads: analyses.map((a) => ({
      adId: a.adId,
      name: a.name,
      adsetId: a.adsetId,
      campaignId: a.campaignId,
      gatesOk: a.gatesOk,
      unmet: a.unmet,
      current: { ...a.cur, ...roundRates(a.rates) },
      previous: { ...a.prev, ...roundRates(a.prevRates) },
      cpa: roundInterval(a.cpa),
      prevCpa: roundInterval(a.prevCpa),
      ctrChange: { z: round(a.ctrTest.z, 3), p: round(a.ctrTest.p, 4) },
      cvrChange: { z: round(a.cvrTest.z, 3), p: round(a.cvrTest.p, 4) },
      ctrTrendPerDay: a.ctrTrend,
      fatigue: a.fatigue,
      anomalies: a.anomalies,
      backend: a.backend,
    })),
    utilisation,
    recommendations: recs,
  };
}

const roundRates = (r: ReturnType<typeof rates>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, round(v, 6)])) as { [K in keyof ReturnType<typeof rates>]: number | null };
const roundInterval = (i: Interval) => ({ estimate: round(i.estimate, 2), low: round(i.low, 2), high: round(i.high, 2) });

export type IntelResult = ReturnType<typeof computeIntelligence>;
export type { Confidence };
