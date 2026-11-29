import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inflateRawSync } from "node:zlib";
import { freshDb } from "./helpers";
import { adminClient, staffClient } from "./m1-helpers";
import * as runsRoute from "@/app/api/v1/admin/intelligence/runs/route";
import * as runRoute from "@/app/api/v1/admin/intelligence/runs/[id]/route";
import * as verifyRoute from "@/app/api/v1/admin/intelligence/runs/[id]/verify/route";
import * as exportRoute from "@/app/api/v1/admin/intelligence/runs/[id]/export/route";
import * as recRoute from "@/app/api/v1/admin/intelligence/recommendations/[id]/route";
import * as settingsRoute from "@/app/api/v1/admin/intelligence/settings/route";
import * as automationRoute from "@/app/api/v1/admin/intelligence/automation/route";
import { cpaInterval, median, normalCdf, poisson, robustZ, theilSen, twoProportion, wilson } from "@/server/intelligence/stats";
import { computeIntelligence } from "@/server/intelligence/engine";
import { evaluateAutomation, executeAutomationAction } from "@/server/intelligence/automation";
import { DEFAULT_INTEL_SETTINGS, type IdDaily, type IntelDataset } from "@/server/intelligence/types";
import type { DsOrder, FinanceDataset } from "@/server/finance/engine/types";
import { renderMarkdown, renderXlsx } from "@/server/reports/intelligence-report";
import { canonicalJson } from "@/server/lib/canonical";
import { metaAdAccounts, metaAds, metaAdsets, metaInsightsDaily, adAccountCurrencyHistory, fxRates } from "@/server/db/schema-meta";
import { syncRuns } from "@/server/db/schema-system";
import { setSecret } from "@/server/integrations/store";
import { localDay } from "@/server/finance/loaders";
import { addDays } from "@/server/intelligence/engine";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());

describe("statistics (pure, reference values)", () => {
  it("normal CDF, Wilson, Poisson (Garwood), CPA interval", () => {
    expect(normalCdf(1.96)).toBeCloseTo(0.975, 4);
    expect(normalCdf(0)).toBeCloseTo(0.5, 6);
    const w = wilson(5, 10);
    expect(w.low).toBeCloseTo(0.2366, 3);
    expect(w.high).toBeCloseTo(0.7634, 3);
    expect(wilson(0, 0)).toEqual({ estimate: null, low: null, high: null });
    expect(poisson(0).high).toBeCloseTo(3.689, 1);
    expect(poisson(10).low).toBeCloseTo(4.795, 1);
    expect(poisson(10).high).toBeCloseTo(18.39, 0);
    const c = cpaInterval(10_000, 10);
    expect(c.estimate).toBe(1_000);
    expect(c.low!).toBeLessThan(1_000);
    expect(c.high!).toBeGreaterThan(1_000);
    expect(cpaInterval(5_000, 0)).toMatchObject({ estimate: null, high: null }); // no conversion: no upper bound, never "0"
  });

  it("two-proportion test, robust z, Theil–Sen", () => {
    const t = twoProportion(120, 1000, 80, 1000);
    expect(t.z!).toBeGreaterThan(2.5);
    expect(t.p!).toBeLessThan(0.01);
    expect(twoProportion(1, 0, 1, 10).z).toBeNull();
    expect(median([3, 1, 2])).toBe(2);
    expect(robustZ([10, 11, 9, 10, 11, 9, 10, 10], 30)!).toBeGreaterThan(10);
    expect(robustZ([1, 2, 3], 10)).toBeNull(); // too little history
    expect(robustZ([8, 9, 8, 9, 9, 9, 9, 8, 9], 80)!).toBeGreaterThan(50); // MAD = 0 fallback (steady budgets)
    expect(robustZ([5, 5, 5, 5, 5, 5, 5], 5)).toBe(0);
    expect(robustZ([5, 5, 5, 5, 5, 5, 5], 6)).toBeNull();
    expect(theilSen([1, 2, 3, 4, 100])).toBe(1); // robust to the outlier
  });
});

// ------------------------------------------------------------ synthetic scenario

const FROM = "2026-11-01";
const TO = "2026-11-14";
const CF = "2026-10-18";
const CT = "2026-10-31";
const ASOF = "2026-11-17T12:00:00.000Z";

function days(from: string, to: string) {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

function adRows(adId: string, adsetId: string, from: string, to: string, f: (i: number, day: string) => Partial<IdDaily>): IdDaily[] {
  return days(from, to).map((day, i) => ({
    adAccountId: "AA",
    date: day,
    campaignId: "C1",
    adsetId,
    adId,
    spendAcct: "0",
    impressions: 2000,
    reach: 1000,
    clicks: 60,
    linkClicks: 50,
    landingPageViews: 45,
    viewContent: 40,
    addToCart: 10,
    initiateCheckout: 6,
    purchases: 0,
    purchaseValueAcct: "0",
    ...f(i, day),
  }));
}

function deliveredOrder(n: number, adId: string | null): DsOrder {
  return {
    id: `o${n}`,
    number: `HT-${String(n).padStart(6, "0")}`,
    status: "delivered",
    placedAt: "2026-11-03T10:00:00.000Z",
    placedDay: "2026-11-03",
    deliveredAt: "2026-11-06T10:00:00.000Z",
    returnedAt: null,
    subtotal: 10_000,
    discount: 0,
    shippingFee: 600,
    wilaya: "16",
    settlementStatus: "awaiting_transfer",
    settlementClosed: false,
    reached: ["pending", "confirmed", "packed", "shipped", "delivered"],
    attribution: adId ? { campaignId: "C1", adsetId: "S_GOOD", adId } : null,
    items: [{ id: `i${n}`, productId: "P1", slug: "dashcam", name: "Dash cam", qty: 1, unitPrice: 10_000, lineTotal: 10_000, unitCost: 4_000, packagingCost: 0, handlingCost: 0, snapshotted: true }],
    overrides: {},
    charges: [],
    allocated: 0,
    courierIssues: 0,
  };
}

function scenario(over: { noRates?: boolean; stale?: boolean; automation?: Partial<IntelDataset["automation"]> } = {}): IntelDataset {
  const all = [FROM, TO];
  const daily: IdDaily[] = [
    // clearly unprofitable: 60 USD/day (15 000 DA), 1 purchase/day, in both periods
    ...adRows("AD_BAD", "S_BAD", CF, TO, () => ({ spendAcct: "60", purchases: 1 })),
    // clearly profitable: 8 USD/day (2 000 DA), 2 purchases/day
    ...adRows("AD_GOOD", "S_GOOD", CF, TO, () => ({ spendAcct: "8", purchases: 2 })),
    // too little data
    ...adRows("AD_SMALL", "S_BAD", "2026-11-12", TO, () => ({ spendAcct: "1", impressions: 100, clicks: 2, linkClicks: 2, purchases: 0 })),
    // fatigue: frequency 2 → 3 → 4 and CTR 3 % → 2 % → 1 % over three weeks
    ...adRows("AD_FAT", "S_GOOD", "2026-10-25", TO, (i) => {
      const w = Math.floor(i / 7);
      return { spendAcct: "4", impressions: 3000, reach: [1500, 1000, 750][w], clicks: [90, 60, 30][w], linkClicks: [80, 55, 28][w], purchases: 1 };
    }),
    // anomaly: spend 8–9 USD then 80 on the last mature day
    ...adRows("AD_ANOM", "S_GOOD", CF, TO, (i, day) => ({ spendAcct: day === TO ? "80" : i % 2 ? "9" : "8", purchases: 2 })),
  ];
  const spendCur = daily.filter((r) => r.date >= FROM && r.date <= TO);
  const orders = Array.from({ length: 12 }, (_, i) => deliveredOrder(i + 1, i < 10 ? "AD_GOOD" : null));
  const finance: FinanceDataset = {
    schema: 1,
    period: { from: all[0], to: all[1], timezone: "Africa/Algiers" },
    asOf: ASOF,
    orders,
    feeSchedule: [],
    adAccounts: [
      {
        id: "AA",
        metaAccountId: "act_111",
        name: "Principal",
        timezone: "Africa/Algiers",
        metaReportedCurrency: "USD",
        currencyHistory: [{ currency: "USD", effectiveFrom: "2026-01-01", createdAt: "2026-01-01T00:00:00.000Z" }],
        fxRates: over.noRates ? [] : [{ id: "r1", currency: "USD", rateDzd: "250", effectiveFrom: "2026-01-01", supersedesId: null, createdAt: "2026-01-01T00:00:00.000Z" }],
      },
    ],
    adSpend: spendCur.map((r) => ({ adAccountId: r.adAccountId, date: r.date, campaignId: r.campaignId, adsetId: r.adsetId, adId: r.adId, spendAcct: r.spendAcct, purchases: r.purchases, purchaseValueAcct: r.purchaseValueAcct })),
    expenses: [],
    entityNames: { campaigns: { C1: "Prospection" }, adsets: {}, ads: { AD_BAD: "Vidéo perdante", AD_GOOD: "Vidéo gagnante" }, products: { P1: "Dash cam" } },
  };
  return {
    schema: 1,
    period: { from: FROM, to: TO, compareFrom: CF, compareTo: CT, timezone: "Africa/Algiers" },
    asOf: ASOF,
    settings: DEFAULT_INTEL_SETTINGS,
    settingsVersion: null,
    entities: {
      campaigns: [{ id: "C1", name: "Prospection", effectiveStatus: "ACTIVE", dailyBudgetAcct: null }],
      adsets: [
        { id: "S_GOOD", campaignId: "C1", name: "Gagnant", effectiveStatus: "ACTIVE", dailyBudgetAcct: "20.0000" },
        { id: "S_BAD", campaignId: "C1", name: "Perdant", effectiveStatus: "ACTIVE", dailyBudgetAcct: "50.0000" },
      ],
      ads: ["AD_BAD", "AD_GOOD", "AD_SMALL", "AD_FAT", "AD_ANOM"].map((id) => ({ id, adsetId: id === "AD_BAD" || id === "AD_SMALL" ? "S_BAD" : "S_GOOD", campaignId: "C1", name: finance.entityNames.ads[id] ?? null, effectiveStatus: "ACTIVE", creativeId: null })),
      creatives: [],
    },
    daily,
    finance,
    freshness: { metaInsights: over.stale ? null : "2026-11-17T10:00:00.000Z", zrParcels: null, zrConfigured: false, metaConfigured: true },
    automation: { settings: { globalEnabled: false, killSwitch: false, dryRun: true, scope: "ad" }, overrides: [], recentActions: [], previousFailures: {}, ...over.automation },
  };
}

const recsFor = (r: ReturnType<typeof computeIntelligence>, adId: string) => r.recommendations.filter((x) => x.entityId === adId).map((x) => x.type);

describe("intelligence engine (pure scenarios)", () => {
  const r = computeIntelligence(scenario());

  it("uses the finance break-even and excludes immature days", () => {
    expect(r.finance.breakEven.cpaPerSubmitted).toBe(6_000);
    expect(r.window).toMatchObject({ from: FROM, to: TO, immatureDays: 0 });
  });

  it("unprofitable ad: 'consider pausing' with high confidence (both periods) — never an automatic action", () => {
    const rec = r.recommendations.find((x) => x.entityId === "AD_BAD" && x.type === "consider_pause")!;
    expect(rec).toMatchObject({ priority: "high", confidence: "high", findingKind: "confirmed" });
    expect(rec.reasoning).toContain("seuil de rentabilité");
    expect(rec.nextStep).toContain("aucune action automatique");
    expect(rec.metrics.cpaBasDa as number).toBeGreaterThan(6_000);
    expect(rec.comparison).toEqual({ current: `${FROM} → ${TO}`, previous: `${CF} → ${CT}` });
    expect(rec.limitations.join(" ")).toContain("attribués par Meta");
  });

  it("profitable ad with delivered orders and a saturated budget: potential scaling (manual decision)", () => {
    expect(recsFor(r, "AD_GOOD")).toContain("scaling_opportunity");
    const rec = r.recommendations.find((x) => x.entityId === "AD_GOOD" && x.type === "scaling_opportunity")!;
    expect(rec.nextStep).toContain("aucune modification automatique");
  });

  it("small sample: wait for more data, with the unmet gates listed", () => {
    const rec = r.recommendations.find((x) => x.entityId === "AD_SMALL")!;
    expect(rec).toMatchObject({ type: "wait_for_data", confidence: "insufficient" });
    expect(rec.missing.join(" ")).toContain("Impressions insuffisantes");
  });

  it("fatigue is a POSSIBLE explanation; an anomaly is a confirmed change with no assumed cause", () => {
    const fat = r.recommendations.find((x) => x.entityId === "AD_FAT" && x.type === "creative_fatigue")!;
    expect(fat.findingKind).toBe("possible_explanation");
    const an = r.recommendations.find((x) => x.entityId === "AD_ANOM" && x.type === "anomaly")!;
    expect(an.findingKind).toBe("confirmed");
    expect(an.reasoning).toContain("cause n’est pas établie");
  });

  it("stale data and missing exchange rates are reported; no profitability conclusion without DZD spend", () => {
    const stale = computeIntelligence(scenario({ stale: true }));
    expect(stale.recommendations[0]).toMatchObject({ type: "data_stale", priority: "high" });
    const nofx = computeIntelligence(scenario({ noRates: true }));
    expect(nofx.recommendations.some((x) => x.type === "missing_fx")).toBe(true);
    expect(nofx.recommendations.some((x) => x.type === "consider_pause" || x.type === "scaling_opportunity")).toBe(false);
    expect(nofx.recommendations.find((x) => x.entityId === "AD_BAD")!.missing.join(" ")).toContain("taux de change manquant");
  });

  it("deterministic: identical dataset → identical output", () => {
    expect(canonicalJson(computeIntelligence(scenario()))).toBe(canonicalJson(r));
  });
});

describe("automation readiness (always disabled execution)", () => {
  it("defaults block every proposal; even with every guard passing it is only a simulation", () => {
    const ds = scenario();
    const res = computeIntelligence(ds);
    const p = evaluateAutomation(ds, res).find((x) => x.adId === "AD_BAD")!;
    expect(p).toMatchObject({ passed: false, consecutiveFailures: 1, outcome: "skipped_guard" });
    expect(p.guards.find((g) => g.name === "global_switch")!.ok).toBe(false);

    const ready = scenario({ automation: { settings: { globalEnabled: true, killSwitch: false, dryRun: false, scope: "ad" }, previousFailures: { AD_BAD: 2 } } });
    const q = evaluateAutomation(ready, computeIntelligence(ready)).find((x) => x.adId === "AD_BAD")!;
    expect(q.guards.every((g) => g.ok)).toBe(true);
    expect(q.outcome).toBe("dry_run"); // never "executed"
    expect(() => executeAutomationAction()).toThrow(/désactivée/);

    const killed = scenario({ automation: { settings: { globalEnabled: true, killSwitch: true, dryRun: false, scope: "ad" }, previousFailures: { AD_BAD: 2 } } });
    expect(evaluateAutomation(killed, computeIntelligence(killed)).find((x) => x.adId === "AD_BAD")!.outcome).toBe("skipped_guard");
    const excluded = scenario({ automation: { settings: { globalEnabled: true, killSwitch: false, dryRun: false, scope: "ad" }, previousFailures: { AD_BAD: 2 }, overrides: [{ adId: "AD_BAD", kind: "never_auto_pause" }] } });
    expect(evaluateAutomation(excluded, computeIntelligence(excluded)).find((x) => x.adId === "AD_BAD")!.outcome).toBe("skipped_guard");
    const cooling = scenario({ automation: { settings: { globalEnabled: true, killSwitch: false, dryRun: false, scope: "ad" }, previousFailures: { AD_BAD: 2 }, recentActions: [{ adId: "AD_BAD", action: "pause_ad", outcome: "dry_run", createdAt: "2026-11-17T00:00:00.000Z" }] } });
    expect(evaluateAutomation(cooling, computeIntelligence(cooling)).find((x) => x.adId === "AD_BAD")!.guards.find((g) => g.name === "cooldown")!.ok).toBe(false);
  });
});

// ------------------------------------------------------------ exports

function unzip(buf: Buffer) {
  const files: Record<string, string> = {};
  let o = 0;
  while (buf.readUInt32LE(o) === 0x04034b50) {
    const comp = buf.readUInt32LE(o + 18);
    const nameLen = buf.readUInt16LE(o + 26);
    const extra = buf.readUInt16LE(o + 28);
    const name = buf.subarray(o + 30, o + 30 + nameLen).toString("utf8");
    const data = buf.subarray(o + 30 + nameLen + extra, o + 30 + nameLen + extra + comp);
    files[name] = inflateRawSync(data).toString("utf8");
    o += 30 + nameLen + extra + comp;
  }
  return files;
}

describe("reports (French, deterministic, no PII)", () => {
  const ds = scenario();
  const res = computeIntelligence(ds);
  const input = { runId: "run-1", generatedAt: ASOF, inputsHash: "a".repeat(64), outputsHash: "b".repeat(64), snapshotId: "snap-1", dataset: ds, result: res, automation: evaluateAutomation(ds, res) };

  it("Markdown: required French sections, evidence per recommendation, reproducibility footer", () => {
    const md = renderMarkdown(input);
    for (const h of ["## 1. Contexte", "## 2. Sources de données et fraîcheur", "## 3. Définitions et méthode", "## 4. Performance publicitaire (attribuée par Meta)", "## 5. Rentabilité et cycle COD (commandes réelles)", "## 6. Tendances, anomalies et diagnostics", "## 7. Recommandations", "## 9. Données manquantes, limites et fiabilité", "## 10. Reproductibilité"]) {
      expect(md).toContain(h);
    }
    expect(md).toContain("Envisager de mettre cette publicité en pause");
    expect(md).toContain("Prochaine étape");
    expect(md).toContain("a".repeat(64));
    expect(md).not.toMatch(/\b(Recommendation|Confidence|Revenue|Delivered)\b/);
    expect(renderMarkdown(input)).toBe(md);
  });

  it("Excel: valid zip, French sheets, byte-identical on re-render", () => {
    const x1 = renderXlsx(input);
    const x2 = renderXlsx(input);
    expect(x1.equals(x2)).toBe(true);
    expect(x1.subarray(0, 2).toString()).toBe("PK");
    const files = unzip(x1);
    const wb = files["xl/workbook.xml"];
    for (const name of ["Résumé", "Données Meta brutes", "Indicateurs normalisés", "Calculs financiers", "Comparaisons", "Cycle des commandes COD", "Historique", "Anomalies", "Recommandations", "Définitions"]) expect(wb).toContain(`name="${name}"`);
    expect(files["xl/worksheets/sheet6.xml"]).toContain("Livrée");
    expect(files["docProps/core.xml"]).toContain(ASOF);
  });
});

// ------------------------------------------------------------ DB / API

describe("intelligence runs (API)", () => {
  it("creates a run from stored data, stores recommendations, verifies, exports once, updates status", async () => {
    const admin = await adminClient();
    const staff = await staffClient(db);
    expect((await staff.call(runsRoute.POST, "POST", "/x", { body: { from: FROM, to: TO } })).status).toBe(403);

    const today = localDay(new Date());
    const from = addDays(today, -9);
    const to = addDays(today, -3);
    const [acc] = await db.insert(metaAdAccounts).values({ metaAccountId: "act_7777777777", name: "Principal", timezoneName: "Africa/Algiers", configuredCurrency: "USD" }).returning();
    await db.insert(adAccountCurrencyHistory).values({ adAccountId: acc.id, currency: "USD", effectiveFrom: "2026-01-01" });
    await db.insert(fxRates).values({ adAccountId: acc.id, currency: "USD", rateDzd: "250", effectiveFrom: "2026-01-01" });
    await db.insert(metaAdsets).values({ id: "901", campaignId: "900", adAccountId: acc.id, name: "Ensemble", dailyBudgetAcct: "10.0000" });
    await db.insert(metaAds).values({ id: "902", adsetId: "901", campaignId: "900", adAccountId: acc.id, name: "Pub test" });
    for (const d of days(addDays(from, -14), to)) {
      await db.insert(metaInsightsDaily).values({ adId: "902", date: d, attributionSetting: "7d_click,1d_view", adAccountId: acc.id, adsetId: "901", campaignId: "900", spendAcct: "10.0000", impressions: 2000, reach: 1500, clicks: 50, linkClicks: 40, landingPageViews: 35, purchases: 1 });
    }
    await setSecret("meta", "system_user_token", "EAAB-test-token-0123456789", { id: null });
    await db.insert(syncRuns).values({ provider: "meta", scope: "insights_daily", status: "succeeded", finishedAt: new Date() });

    const created = await admin.call(runsRoute.POST, "POST", "/x", { body: { from, to } });
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    const id = created.data.run.id;
    const recs = created.data.result.recommendations as { entityId: string; type: string }[];
    expect(recs.some((r) => r.entityId === "902")).toBe(true);

    const got = await admin.call(runRoute.GET, "GET", "/x", { params: { id } });
    expect(got.data.recommendations.length).toBe(recs.length);
    expect((await admin.call(verifyRoute.POST, "POST", "/x", { params: { id } })).data.reproducible).toBe(true);

    const md1 = await admin.call(exportRoute.GET, "GET", "/x", { params: { id }, query: { format: "md" } });
    expect(md1.status).toBe(200);
    expect(md1.res.headers.get("content-type")).toContain("text/markdown");
    const sha = md1.res.headers.get("x-content-sha256");
    const md2 = await admin.call(exportRoute.GET, "GET", "/x", { params: { id }, query: { format: "md" } });
    expect(md2.res.headers.get("x-content-sha256")).toBe(sha);
    const xl = await admin.call(exportRoute.GET, "GET", "/x", { params: { id }, query: { format: "xlsx" } });
    expect(xl.res.headers.get("content-disposition")).toContain(".xlsx");

    const recId = got.data.recommendations[0].id;
    expect((await admin.call(recRoute.PATCH, "PATCH", "/x", { params: { id: recId }, body: { status: "acknowledged" } })).data.recommendation.status).toBe("acknowledged");
  });

  it("settings are versioned; automation switches never enable execution", async () => {
    const admin = await adminClient();
    const s = await admin.call(settingsRoute.PUT, "PUT", "/x", { body: { settings: { minConversions: 10 }, note: "Plus prudent" } });
    expect(s.data).toMatchObject({ version: 1, settings: { minConversions: 10 } });
    expect((await admin.call(settingsRoute.PUT, "PUT", "/x", { body: { settings: { unknownKey: 1 }, note: "x" } })).status).toBe(422);
    const a = await admin.call(automationRoute.PUT, "PUT", "/x", { body: { globalEnabled: true, dryRun: false } });
    expect(a.data).toMatchObject({ settings: { globalEnabled: true, dryRun: false, scope: "ad" }, executionEnabled: false });
    const g = await admin.call(automationRoute.GET, "GET", "/x");
    expect(g.data.actions.every((x: { outcome: string }) => x.outcome !== "executed")).toBe(true);
    const staff = await staffClient(db);
    expect((await staff.call(automationRoute.GET, "GET", "/x")).status).toBe(403);
  });
});
