import { BASIS, ORDER_STATUS } from "@/admin/lib/labels-fr";
import type { OrderStatusId } from "@/lib/domain";
import { FINANCE_ENGINE_VERSION } from "../finance/engine/types";
import { fmtDa, fmtNum, fmtPct, type IntelResult } from "../intelligence/engine";
import type { AutomationProposal } from "../intelligence/automation";
import type { IntelDataset } from "../intelligence/types";
import { buildXlsx, type Cell, type Sheet } from "./xlsx";

/*
 * Self-contained French reports (Markdown + Excel) for people and external
 * AI agents. Rendered ONLY from a frozen run (dataset + recomputed outputs),
 * with no clock: the same run always renders the same bytes. Aggregates and
 * order numbers only — no customer names, phones or addresses.
 */

export interface ReportInput {
  runId: string;
  generatedAt: string;
  inputsHash: string;
  outputsHash: string;
  snapshotId: string;
  dataset: IntelDataset;
  result: IntelResult;
  automation: AutomationProposal[];
}

const PRIORITY: Record<string, string> = { high: "Haute", medium: "Moyenne", low: "Faible" };
const CONFIDENCE: Record<string, string> = { high: "Élevée", medium: "Moyenne", low: "Faible", insufficient: "Insuffisante" };
const FINDING: Record<string, string> = { confirmed: "Constat confirmé", possible_explanation: "Explication possible (non prouvée)" };
const OUTCOME: Record<string, string> = { none: "Aucune action", skipped_guard: "Bloquée par une garde", dry_run: "Simulation", executed: "Exécutée" };
const LEVEL: Record<string, string> = { account: "Compte", campaign: "Campagne", adset: "Ensemble de publicités", ad: "Publicité" };
const basisLabel = (b: string) => BASIS[b === "mixed" ? "expected" : b]?.label ?? b;
const statusLabel = (s: string) => ORDER_STATUS[s as OrderStatusId]?.label ?? s;
const mdCell = (v: string) => v.replace(/\|/g, "\\|").replace(/\n/g, " ");

export const DEFINITIONS: [string, string][] = [
  ["Commande soumise", "Commande passée sur le site (paiement à la livraison) ; c’est l’événement « Purchase » envoyé à Meta. Ce n’est pas un chiffre d’affaires."],
  ["Chiffre d’affaires livré", "Somme (sous-total − remise) des commandes livrées. Les frais de livraison payés par le client sont conservés par le transporteur : ils ne sont ni recette ni coût."],
  ["Marge sur coûts variables", "Chiffre d’affaires livré − coûts d’achat (figés à la confirmation) − emballage − préparation − frais transporteur réels − frais de retour − écarts de versement."],
  ["CPA par commande soumise", "Dépenses publicitaires (DA) / commandes soumises de la période."],
  ["CPA par commande livrée", "Dépenses publicitaires (DA) / commandes livrées de la cohorte."],
  ["Seuil de rentabilité (CPA)", "Marge / (livrées + retours + annulées) : coût publicitaire maximal par commande soumise sans perte."],
  ["CPA Meta", "Dépense / achats attribués par Meta. Mesure de la plateforme, différente des commandes réelles."],
  ["ROAS Meta", "Valeur des achats attribués par Meta / dépense. N’est jamais une mesure de rentabilité de l’entreprise."],
  ["Taux de livraison", "Livrées / (livrées + retours) sur la cohorte de commandes passées dans la période."],
  ["Retour (RTO)", "Colis revenu à l’expéditeur ; frais de retour réels, ou estimés depuis le barème saisi, sinon manquants."],
  ["Dépenses en DA", "Dépense du jour dans la devise du compte × taux saisi manuellement pour ce compte et en vigueur ce jour-là. Sans taux : non converti (incomplet)."],
  ["Intervalle du CPA", "Intervalle de Poisson (approximation de Wilson–Hilferty) sur le nombre d’achats, au niveau de confiance indiqué."],
  ["Comparaison de taux", "Test z de deux proportions ; une variation est significative si p < 1 − niveau de confiance."],
  ["Anomalie", "Valeur du dernier jour mature dont le z robuste (médiane / MAD sur l’historique) dépasse le seuil."],
  ["Fatigue créative possible", "Répétition en hausse et CTR en baisse sur trois fenêtres de 7 jours consécutives : compatible avec une lassitude, sans la prouver."],
  ["Fiabilité", "Élevée / moyenne / faible selon l’échantillon et la position de l’intervalle ; « insuffisante » quand les seuils minimaux ne sont pas atteints."],
  ["Estimé / Réel / Manquant", "Réel = valeur justifiée ; Estimé = calculée depuis un barème saisi ; Estimation non vérifiée = barème sans justificatif vérifié ; Manquant = inconnue (jamais remplacée par 0)."],
];

// ------------------------------------------------------------ Markdown

export function renderMarkdown(x: ReportInput): string {
  const r = x.result;
  const f = r.finance;
  const ds = x.dataset;
  const L: string[] = [];
  const p = (s = "") => L.push(s);
  p(`# Rapport d’intelligence publicitaire — ${r.period.from} → ${r.period.to}`);
  p();
  p(`> Généré le ${x.generatedAt} · fuseau ${r.period.timezone} · moteurs ${r.engineVersion} / ${FINANCE_ENGINE_VERSION} · rapport ${x.runId}`);
  p(`> Document autonome et reproductible : il est calculé uniquement à partir des données figées identifiées ci-dessous (section 10).`);
  p();
  p("## 1. Contexte");
  p();
  p("- Activité : boutique en ligne en Algérie, paiement à la livraison (COD). L’événement « Purchase » correspond à une commande **soumise**, pas à une vente encaissée.");
  p(`- Période analysée : ${r.period.from} → ${r.period.to}. Fenêtre retenue pour les conclusions : ${r.window.from} → ${r.window.to}${r.window.immatureDays ? ` (${r.window.immatureDays} jour(s) récent(s) exclu(s) : attribution Meta encore en cours)` : ""}.`);
  p(`- Période de comparaison : ${r.period.compareFrom} → ${r.period.compareTo}.`);
  p(`- Niveau de confiance : ${fmtPct(r.settings.confidence, 0)} · réglages version ${ds.settingsVersion ?? "par défaut"}.`);
  p();
  if (ds.finance.adAccounts.length) {
    p("| Compte publicitaire | Identifiant | Devise configurée | Devise Meta | Fuseau |");
    p("|---|---|---|---|---|");
    for (const a of ds.finance.adAccounts) {
      const cur = a.currencyHistory.at(-1)?.currency ?? "non configurée";
      p(`| ${mdCell(a.name)} | ${a.metaAccountId} | ${cur} | ${a.metaReportedCurrency ?? "n.d."} | ${a.timezone ?? "n.d."} |`);
    }
  } else p("Aucun compte publicitaire enregistré.");
  p();
  p("## 2. Sources de données et fraîcheur");
  p();
  p("| Source | Dernière synchronisation réussie | État |");
  p("|---|---|---|");
  p(`| Performances Meta (insights) | ${r.freshness.metaInsights ?? "jamais"} | ${!r.freshness.metaConfigured ? "Non configurée" : r.freshness.stale ? "Non à jour" : "À jour"} |`);
  p(`| Statuts ZR Express | ${r.freshness.zrParcels ?? "jamais"} | ${r.freshness.zrConfigured ? "Configurée" : "Non configurée"} |`);
  p(`| Commandes, coûts, versements | lecture au ${r.asOf} | Base de données de la boutique |`);
  p();
  p("## 3. Définitions et méthode");
  p();
  for (const [k, v] of DEFINITIONS) p(`- **${k}** : ${v}`);
  p();
  p("## 4. Performance publicitaire (attribuée par Meta)");
  p();
  if (r.ads.length === 0) p("Aucune donnée de performance sur la période.");
  else {
    p("| Publicité | Dépense | Impressions | Clics | CTR | Achats Meta | CPA Meta [intervalle] | Fiabilité |");
    p("|---|---:|---:|---:|---:|---:|---|---|");
    for (const a of r.ads)
      p(
        `| ${mdCell(a.name ?? a.adId)} | ${fmtDa(a.current.spendDzd)} | ${fmtNum(a.current.impressions)} | ${fmtNum(a.current.clicks)} | ${fmtPct(a.current.ctr, 2)} | ${fmtNum(a.current.purchases)} | ${fmtDa(a.cpa.estimate)} [${fmtDa(a.cpa.low)} – ${fmtDa(a.cpa.high)}] | ${a.gatesOk ? "Seuils atteints" : "Insuffisante"} |`,
      );
  }
  p();
  p("## 5. Rentabilité et cycle COD (commandes réelles)");
  p();
  p(`Cohorte : commandes passées du ${f.period.from} au ${f.period.to}. ${f.maturity.mature ? "Cohorte mature." : "**Cohorte non mature : chiffres provisoires.**"}`);
  p();
  p("| Indicateur | Valeur | Base |");
  p("|---|---:|---|");
  const row = (k: string, v: string, b = "") => p(`| ${k} | ${v} | ${b} |`);
  row("Commandes soumises", fmtNum(f.counts.submitted));
  row("Confirmées / livrées / retours / annulées / en cours", `${f.counts.confirmed} / ${f.counts.delivered} / ${f.counts.rto} / ${f.counts.cancelled} / ${f.counts.open}`);
  row("Valeur soumise (non comptée en CA)", fmtDa(f.revenue.submittedValue));
  row("Chiffre d’affaires livré", fmtDa(f.revenue.deliveredRevenue), "Réel");
  row("Frais de livraison conservés par le transporteur (hors CA)", fmtDa(f.revenue.courierRetainedShipping));
  row("Encaissé (versements affectés)", fmtDa(f.revenue.cashReceived), "Réel");
  row("Coûts d’achat", fmtDa(f.costs.product.amount), basisLabel(f.costs.product.basis));
  row("Emballage + préparation", fmtDa(f.costs.packaging.amount + f.costs.handling.amount), basisLabel(f.costs.packaging.basis));
  row("Frais transporteur réels", fmtDa(f.costs.courierCharges.amount), basisLabel(f.costs.courierCharges.basis));
  row("Frais de retour (RTO)", fmtDa(f.costs.rtoFees.amount), basisLabel(f.costs.rtoFees.basis));
  row("Écarts de versement", fmtDa(f.costs.transferShortfall.amount), "Réel");
  row("Marge sur coûts variables", fmtDa(f.contribution.amount), f.contribution.incompleteOrders ? `${f.contribution.incompleteOrders} commande(s) exclue(s) : coûts manquants` : "");
  row("Dépenses publicitaires", fmtDa(f.adSpend.dzd), f.adSpend.complete ? "Converties au taux saisi" : "Incomplet : taux manquant");
  row("CPA par commande soumise / livrée", `${fmtDa(f.cpa.submitted)} / ${fmtDa(f.cpa.delivered)}`);
  row("Seuil de rentabilité (CPA par soumise / par livrée)", `${fmtDa(f.breakEven.cpaPerSubmitted)} / ${fmtDa(f.breakEven.cpaPerDelivered)}`);
  row("Taux de confirmation / livraison / retour", `${fmtPct(f.rates.confirmation)} / ${fmtPct(f.rates.delivery)} / ${fmtPct(f.rates.rto)}`);
  row("Achats Meta / ROAS Meta (déclarés par Meta)", `${fmtNum(f.metaReported.purchases)} / ${f.metaReported.roas === null ? "n.d." : fmtNum(f.metaReported.roas, 2)}`);
  p();
  p("Le bénéfice net n’est pas inclus : il est calculé uniquement sur demande explicite (Finances → « Calculer le bénéfice net »).");
  p();
  p("## 6. Tendances, anomalies et diagnostics");
  p();
  const fat = r.ads.filter((a) => a.fatigue.flagged);
  const anomalies = r.ads.flatMap((a) => a.anomalies.map((an) => ({ ...an, ad: a.name ?? a.adId })));
  p(`- Écart achats Meta / commandes attribuées : ${r.account.divergence === null ? "n.d." : fmtPct(r.account.divergence)} (${fmtNum(r.account.metaPurchases)} achats Meta, ${fmtNum(r.account.backendAttributed)} commandes attribuées).`);
  p(`- Fatigue créative possible : ${fat.length ? fat.map((a) => a.name ?? a.adId).join(", ") : "aucune"}.`);
  p(`- Anomalies : ${anomalies.length ? anomalies.map((a) => `${a.ad} (${a.metric}, ${a.day}, z = ${fmtNum(a.z, 1)})`).join(" ; ") : "aucune"}.`);
  const util = r.utilisation.filter((u) => u.utilisation !== null);
  if (util.length) p(`- Utilisation du budget des ensembles : ${util.map((u) => `${u.name ?? u.adsetId} ${fmtPct(u.utilisation)}`).join(" ; ")}.`);
  p();
  p("## 7. Recommandations");
  p();
  if (r.recommendations.length === 0) p("Aucune recommandation.");
  r.recommendations.forEach((rec, i) => {
    p(`### ${i + 1}. ${rec.title}${rec.entityName || rec.entityId ? ` — ${LEVEL[rec.entityLevel]} ${rec.entityName ?? rec.entityId}` : ""}`);
    p();
    p(`- Priorité : ${PRIORITY[rec.priority]} · Fiabilité : ${CONFIDENCE[rec.confidence]} · Nature : ${FINDING[rec.findingKind]}`);
    if (rec.comparison) p(`- Période : ${rec.comparison.current} (comparée à ${rec.comparison.previous})`);
    p(`- Raisonnement : ${rec.reasoning}`);
    const metrics = Object.entries(rec.metrics).filter(([, v]) => v !== null);
    if (metrics.length) p(`- Indicateurs : ${metrics.map(([k, v]) => `${k} = ${typeof v === "number" ? fmtNum(v, Number.isInteger(v) ? 0 : 4) : v}`).join(" ; ")}`);
    for (const c of rec.calculation) p(`- Calcul : ${c.formula} (${Object.entries(c.values).map(([k, v]) => `${k} = ${v ?? "n.d."}`).join(", ")})`);
    if (rec.missing.length) p(`- Données manquantes : ${rec.missing.join(" ; ")}`);
    p(`- Limites : ${rec.limitations.join(" ")}`);
    p(`- Prochaine étape : ${rec.nextStep}`);
    p();
  });
  p("## 8. Automatisation (préparation, désactivée)");
  p();
  const a = ds.automation.settings;
  p(`Interrupteur général : ${a.globalEnabled ? "activé" : "désactivé"} · arrêt d’urgence : ${a.killSwitch ? "actif" : "inactif"} · mode simulation : ${a.dryRun ? "oui" : "non"} · portée : publicités individuelles uniquement. Aucune action n’est envoyée à Meta dans cette version.`);
  p();
  const props = x.automation.filter((pr) => pr.outcome !== "none");
  if (props.length) for (const pr of props) p(`- ${pr.adId} : ${OUTCOME[pr.outcome]} — ${pr.reason}`);
  else p("Aucune proposition de pause.");
  p();
  p("## 9. Données manquantes, limites et fiabilité");
  p();
  if (f.issues.length === 0) p("Aucun point signalé par le calcul financier.");
  for (const i of f.issues) p(`- [${i.severity === "blocking" ? "Bloquant" : i.severity === "warning" ? "Attention" : "Info"}] ${i.message} (${i.count})${i.examples.length ? ` : ${i.examples.join(", ")}` : ""}`);
  p("- Les résultats attribués par Meta et les commandes réelles sont présentés séparément et ne doivent pas être additionnés.");
  p("- Les explications possibles ne sont pas des causes établies ; seules les variations statistiquement significatives sont des constats.");
  p();
  p("## 10. Reproductibilité");
  p();
  p(`- Instantané des données : ${x.snapshotId}`);
  p(`- Empreinte des données d’entrée (SHA-256) : \`${x.inputsHash}\``);
  p(`- Empreinte des résultats (SHA-256) : \`${x.outputsHash}\``);
  p(`- Mêmes données + mêmes versions de moteur ⇒ mêmes résultats. Les nouvelles données ne modifient jamais ce rapport.`);
  p();
  return L.join("\n");
}

// ------------------------------------------------------------ Excel

export function renderXlsx(x: ReportInput): Buffer {
  const r = x.result;
  const f = r.finance;
  const ds = x.dataset;
  const sheets: Sheet[] = [];
  const kv = (k: string, v: Cell): Cell[] => [k, v];

  sheets.push({
    name: "Résumé",
    widths: [48, 60],
    rows: [
      ["Indicateur", "Valeur"],
      kv("Période", `${r.period.from} → ${r.period.to}`),
      kv("Fenêtre retenue", `${r.window.from} → ${r.window.to}`),
      kv("Comparaison", `${r.period.compareFrom} → ${r.period.compareTo}`),
      kv("Fuseau horaire", r.period.timezone),
      kv("Généré le", x.generatedAt),
      kv("Moteurs", `${r.engineVersion} / ${FINANCE_ENGINE_VERSION}`),
      kv("Empreinte des données (SHA-256)", x.inputsHash),
      kv("Empreinte des résultats (SHA-256)", x.outputsHash),
      kv("Dernière synchronisation Meta", r.freshness.metaInsights ?? "jamais"),
      kv("Commandes soumises", f.counts.submitted),
      kv("Commandes livrées", f.counts.delivered),
      kv("Retours (RTO)", f.counts.rto),
      kv("Chiffre d’affaires livré (DA, réel)", f.revenue.deliveredRevenue),
      kv("Marge sur coûts variables (DA)", f.contribution.amount),
      kv("Dépenses publicitaires (DA)", f.adSpend.dzd),
      kv("Dépenses complètes", f.adSpend.complete ? "Oui" : "Non (taux manquant)"),
      kv("CPA par commande soumise (DA)", f.cpa.submitted),
      kv("CPA par commande livrée (DA)", f.cpa.delivered),
      kv("Seuil de rentabilité par commande soumise (DA)", f.breakEven.cpaPerSubmitted),
      kv("Taux de livraison", f.rates.delivery),
      kv("Achats attribués par Meta (plateforme)", f.metaReported.purchases),
      kv("Recommandations", r.recommendations.length),
    ],
  });

  sheets.push({
    name: "Données Meta brutes",
    rows: [
      ["Date (fuseau du compte)", "Compte", "Campagne", "Ensemble", "Publicité", "Dépense (devise du compte)", "Impressions", "Couverture", "Clics", "Clics sur lien", "Vues de page", "Ajouts au panier", "Débuts de commande", "Achats Meta", "Valeur achats Meta (devise du compte)"],
      ...[...ds.daily]
        .sort((a, b) => a.date.localeCompare(b.date) || a.adId.localeCompare(b.adId))
        .map((d) => [d.date, d.adAccountId, d.campaignId, d.adsetId, d.adId, Number(d.spendAcct), d.impressions, d.reach, d.clicks, d.linkClicks, d.landingPageViews, d.addToCart, d.initiateCheckout, d.purchases, Number(d.purchaseValueAcct)]),
    ],
  });

  sheets.push({
    name: "Indicateurs normalisés",
    rows: [
      ["Publicité", "Nom", "Période", "Dépense (DA)", "Impressions", "Clics", "CTR", "CPM (DA)", "Répétition", "Taux vue de page", "Taux ajout panier", "Taux début commande", "Taux achat", "Achats Meta", "CPA Meta (DA)", "CPA bas (DA)", "CPA haut (DA)", "Seuils atteints"],
      ...r.ads.flatMap((a) => [
        [a.adId, a.name, "Actuelle", a.current.spendDzd, a.current.impressions, a.current.clicks, a.current.ctr, a.current.cpm, a.current.frequency, a.current.lpvRate, a.current.atcRate, a.current.checkoutRate, a.current.purchaseRate, a.current.purchases, a.cpa.estimate, a.cpa.low, a.cpa.high, a.gatesOk ? "Oui" : `Non : ${a.unmet.join(" ; ")}`],
        [a.adId, a.name, "Précédente", a.previous.spendDzd, a.previous.impressions, a.previous.clicks, a.previous.ctr, a.previous.cpm, a.previous.frequency, a.previous.lpvRate, a.previous.atcRate, a.previous.checkoutRate, a.previous.purchaseRate, a.previous.purchases, a.prevCpa.estimate, a.prevCpa.low, a.prevCpa.high, ""],
      ]),
    ],
  });

  sheets.push({
    name: "Calculs financiers",
    widths: [50, 80, 18],
    rows: [
      ["Étape", "Formule", "Résultat"],
      ...f.trace.map((t) => [t.label, `${t.formula}${Object.keys(t.values).length ? ` [${Object.entries(t.values).map(([k, v]) => `${k}=${v ?? "n.d."}`).join(", ")}]` : ""}`, t.result]),
      [],
      ["Poste de coût", "Base (Estimé / Réel / Manquant)", "Montant (DA)"],
      ["Coûts d’achat", basisLabel(f.costs.product.basis), f.costs.product.amount],
      ["Emballage", basisLabel(f.costs.packaging.basis), f.costs.packaging.amount],
      ["Préparation", basisLabel(f.costs.handling.basis), f.costs.handling.amount],
      ["Autres coûts", basisLabel(f.costs.other.basis), f.costs.other.amount],
      ["Frais transporteur", basisLabel(f.costs.courierCharges.basis), f.costs.courierCharges.amount],
      ["Frais de retour (RTO)", basisLabel(f.costs.rtoFees.basis), f.costs.rtoFees.amount],
      ["Écarts de versement", basisLabel(f.costs.transferShortfall.basis), f.costs.transferShortfall.amount],
    ],
  });

  const bd = (title: string, rows: typeof f.breakdowns.byAd) => [
    [title, "Nom", "Soumises", "Livrées", "Retours", "En cours", "CA livré (DA)", "Coûts (DA)", "Marge (DA)", "Dépense (DA)", "CPA soumise (DA)", "CPA livrée (DA)", "Marge après publicité (DA)", "Taux de livraison", "Achats Meta", "Commandes exclues (coûts manquants)"],
    ...rows.map((b) => [b.key === "non_attribue" ? "Non attribué" : b.key, b.name, b.submitted, b.delivered, b.rto, b.open, b.revenue, b.costs, b.contribution, b.spendIncomplete ? null : b.spendDzd, b.cpaSubmitted, b.cpaDelivered, b.contributionAfterAds, b.deliveryRate, b.metaPurchases, b.incompleteOrders]),
  ];
  sheets.push({ name: "Comparaisons", rows: [...bd("Campagne", f.breakdowns.byCampaign), [], ...bd("Ensemble de publicités", f.breakdowns.byAdset), [], ...bd("Publicité", f.breakdowns.byAd), [], ...bd("Produit", f.breakdowns.byProduct)] });

  sheets.push({
    name: "Cycle des commandes COD",
    rows: [
      ["Commande", "Statut", "Jour de commande", "Valeur soumise (DA)", "CA livré (DA, réel)", "Coût d’achat (DA)", "Emballage (DA)", "Préparation (DA)", "Frais transporteur (DA)", "Frais de retour (DA)", "Base frais de retour", "Écart de versement (DA)", "Marge (DA)", "Encaissé (DA)", "Données manquantes"],
      ...f.orders.map((o) => [o.number, statusLabel(o.status), o.placedDay, o.submittedValue, o.revenue, o.productCost, o.packaging, o.handling, o.courierCharges, o.rtoFee, o.rtoFeeBasis ? basisLabel(o.rtoFeeBasis) : "", o.transferShortfall, o.contribution, o.allocated, o.missing.join(" ; ")]),
    ],
  });

  const byDay = new Map<string, { spend: number; imp: number; clicks: number; purchases: number }>();
  for (const d of ds.daily) {
    const v = byDay.get(d.date) ?? { spend: 0, imp: 0, clicks: 0, purchases: 0 };
    v.spend += Number(d.spendAcct);
    v.imp += d.impressions;
    v.clicks += d.clicks;
    v.purchases += d.purchases;
    byDay.set(d.date, v);
  }
  sheets.push({
    name: "Historique",
    rows: [
      ["Date", "Dépense (devise du compte)", "Impressions", "Clics", "CTR", "Achats Meta", "Commandes soumises (réelles)", "Livrées (réelles)", "Marge (DA)"],
      ...[...new Set([...byDay.keys(), ...f.breakdowns.byDay.map((b) => b.key)])].sort().map((day) => {
        const v = byDay.get(day);
        const b = f.breakdowns.byDay.find((x) => x.key === day);
        return [day, v ? Math.round(v.spend * 10000) / 10000 : null, v?.imp ?? null, v?.clicks ?? null, v && v.imp > 0 ? v.clicks / v.imp : null, v?.purchases ?? null, b?.submitted ?? 0, b?.delivered ?? 0, b?.contribution ?? 0];
      }),
    ],
  });

  sheets.push({
    name: "Anomalies",
    rows: [
      ["Publicité", "Type", "Jour", "Valeur", "z robuste", "Détail"],
      ...r.ads.flatMap((a) => a.anomalies.map((an) => [a.name ?? a.adId, an.metric, an.day, an.value, an.z, "Écart fort par rapport à l’historique (cause non établie)"])),
      ...r.ads.filter((a) => a.fatigue.flagged).map((a) => [a.name ?? a.adId, "fatigue possible", r.window.to, a.fatigue.windows[2].frequency, null, `Répétition ${a.fatigue.windows.map((w) => w.frequency).join(" → ")} ; CTR ${a.fatigue.windows.map((w) => w.ctr).join(" → ")}`]),
    ],
  });

  sheets.push({
    name: "Recommandations",
    widths: [6, 34, 22, 26, 10, 12, 26, 90, 60, 60, 60],
    rows: [
      ["N°", "Recommandation", "Niveau", "Entité", "Priorité", "Fiabilité", "Nature", "Raisonnement", "Prochaine étape", "Données manquantes", "Limites"],
      ...r.recommendations.map((rec, i) => [i + 1, rec.title, LEVEL[rec.entityLevel], rec.entityName ?? rec.entityId ?? "", PRIORITY[rec.priority], CONFIDENCE[rec.confidence], FINDING[rec.findingKind], rec.reasoning, rec.nextStep, rec.missing.join(" ; "), rec.limitations.join(" ")]),
    ],
  });

  sheets.push({ name: "Définitions", widths: [36, 120], rows: [["Terme", "Définition"], ...DEFINITIONS.map(([k, v]) => [k, v])] });

  return buildXlsx(sheets, { title: `Rapport d’intelligence publicitaire ${r.period.from} – ${r.period.to}`, createdAt: x.generatedAt });
}
