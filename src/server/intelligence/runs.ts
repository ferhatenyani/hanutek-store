import "server-only";
import { and, asc, between, desc, eq, gte, isNull } from "drizzle-orm";
import { getDb, type DbOrTx } from "../db/client";
import { metaAds, metaAdsets, metaCampaigns, metaCreatives, metaInsightsDaily } from "../db/schema-meta";
import {
  automationActions,
  automationEntityOverrides,
  automationEvaluations,
  automationRules,
  automationSettings,
  intelligenceRuns,
  intelligenceSettings,
  recommendations,
} from "../db/schema-intel";
import { syncRuns } from "../db/schema-system";
import { getSettings, readSecret } from "../integrations/store";
import { loadFinanceDataset, REPORT_TZ } from "../finance/loaders";
import { AppError } from "../lib/errors";
import { audit, type AuditActor } from "../services/audit";
import { freezeSnapshot, hashOf, loadSnapshot } from "../reports/snapshots";
import { addDays, computeIntelligence } from "./engine";
import { evaluateAutomation } from "./automation";
import { DEFAULT_INTEL_SETTINGS, INTELLIGENCE_ENGINE_VERSION, type IntelDataset, type IntelSettings } from "./types";

/*
 * Intelligence runs: load → freeze (report_snapshots, kind "intelligence") →
 * compute → store the run, its recommendations and the automation
 * evaluations (readiness log). Reproducible with verify().
 */

// ------------------------------------------------------------ settings

export async function currentIntelSettings(d: DbOrTx): Promise<{ version: number | null; settings: IntelSettings }> {
  const [row] = await d.select().from(intelligenceSettings).orderBy(desc(intelligenceSettings.version)).limit(1);
  return row ? { version: row.version, settings: { ...DEFAULT_INTEL_SETTINGS, ...(row.config as Partial<IntelSettings>) } } : { version: null, settings: DEFAULT_INTEL_SETTINGS };
}

export async function saveIntelSettings(patch: Partial<IntelSettings>, note: string, actor: AuditActor) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const cur = await currentIntelSettings(tx);
    const next = { ...cur.settings, ...patch };
    const [row] = await tx.insert(intelligenceSettings).values({ version: (cur.version ?? 0) + 1, config: next, note, createdBy: actor.id }).returning();
    await audit(tx, actor, "intelligence.settings", { type: "intelligence_settings", id: String(row.version) }, { before: cur.settings, after: next });
    return { version: row.version, settings: next };
  });
}

export async function automationState(d: DbOrTx) {
  const [s] = await d.select().from(automationSettings).where(eq(automationSettings.id, 1));
  return s ?? { id: 1, globalEnabled: false, killSwitch: false, dryRun: true, scope: "ad", updatedBy: null, updatedAt: new Date(0) };
}

export async function saveAutomationSettings(patch: { globalEnabled?: boolean; killSwitch?: boolean; dryRun?: boolean }, actor: AuditActor) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const before = await automationState(tx);
    const next = { globalEnabled: patch.globalEnabled ?? before.globalEnabled, killSwitch: patch.killSwitch ?? before.killSwitch, dryRun: patch.dryRun ?? before.dryRun };
    await tx
      .insert(automationSettings)
      .values({ id: 1, ...next, scope: "ad", updatedBy: actor.id })
      .onConflictDoUpdate({ target: automationSettings.id, set: { ...next, updatedBy: actor.id, updatedAt: new Date() } });
    await audit(tx, actor, "automation.settings", { type: "automation_settings", id: "1" }, { before, after: next });
    return { ...next, scope: "ad" };
  });
}

// ------------------------------------------------------------ dataset

async function lastSuccess(d: DbOrTx, provider: "meta" | "zr_express", scope: string) {
  const [r] = await d
    .select({ at: syncRuns.finishedAt })
    .from(syncRuns)
    .where(and(eq(syncRuns.provider, provider), eq(syncRuns.scope, scope), eq(syncRuns.status, "succeeded")))
    .orderBy(desc(syncRuns.finishedAt))
    .limit(1);
  return r?.at?.toISOString() ?? null;
}

export async function loadIntelDataset(d: DbOrTx, p: { from: string; to: string; compareFrom: string; compareTo: string }, asOf = new Date()): Promise<IntelDataset> {
  const { version, settings } = await currentIntelSettings(d);
  const { config: meta } = await getSettings("meta", d);
  const attribution = meta.attributionWindows.join(",");
  const histFrom = [p.compareFrom, addDays(p.to, -(settings.historyDays + 21))].sort()[0];
  const [finance, daily, campaigns, adsets, ads, creatives, auto, overrides, actions, metaIns, zrParcels, metaToken, zr] = await Promise.all([
    loadFinanceDataset(d, p.from, p.to, asOf),
    d
      .select()
      .from(metaInsightsDaily)
      .where(and(between(metaInsightsDaily.date, histFrom, p.to), eq(metaInsightsDaily.attributionSetting, attribution)))
      .orderBy(asc(metaInsightsDaily.date), asc(metaInsightsDaily.adId)),
    d.select().from(metaCampaigns).orderBy(asc(metaCampaigns.id)),
    d.select().from(metaAdsets).orderBy(asc(metaAdsets.id)),
    d.select().from(metaAds).orderBy(asc(metaAds.id)),
    d.select().from(metaCreatives).orderBy(asc(metaCreatives.id)),
    automationState(d),
    d.select().from(automationEntityOverrides).where(isNull(automationEntityOverrides.removedAt)).orderBy(asc(automationEntityOverrides.adId)),
    d.select().from(automationActions).where(gte(automationActions.createdAt, new Date(asOf.getTime() - 30 * 86_400_000))).orderBy(asc(automationActions.createdAt)),
    lastSuccess(d, "meta", "insights_daily"),
    lastSuccess(d, "zr_express", "parcels"),
    readSecret("meta", "system_user_token", d),
    // through the same handle: never a second connection while a transaction is open
    getSettings("zr_express", d).then(async (z) => Boolean(z.config.tenantId && (await readSecret("zr_express", "api_key", d)))),
  ]);
  // consecutive failures so far: latest evaluation of each ad on an EARLIER window
  // (re-running the same period never counts twice)
  const evals = await d
    .select({ adId: automationEvaluations.adId, n: automationEvaluations.consecutiveFailures, windowTo: automationEvaluations.windowTo })
    .from(automationEvaluations)
    .orderBy(desc(automationEvaluations.createdAt))
    .limit(5000);
  const previousFailures: Record<string, number> = {};
  for (const e of evals) if (e.windowTo < p.to && previousFailures[e.adId] === undefined) previousFailures[e.adId] = e.n;

  return {
    schema: 1,
    period: { ...p, timezone: REPORT_TZ },
    asOf: asOf.toISOString(),
    settings,
    settingsVersion: version,
    entities: {
      campaigns: campaigns.map((c) => ({ id: c.id, name: c.name, effectiveStatus: c.effectiveStatus, dailyBudgetAcct: c.dailyBudgetAcct })),
      adsets: adsets.map((s) => ({ id: s.id, campaignId: s.campaignId, name: s.name, effectiveStatus: s.effectiveStatus, dailyBudgetAcct: s.dailyBudgetAcct })),
      ads: ads.map((a) => ({ id: a.id, adsetId: a.adsetId, campaignId: a.campaignId, name: a.name, effectiveStatus: a.effectiveStatus, creativeId: a.creativeId })),
      creatives: creatives.map((c) => ({ id: c.id, title: c.title })),
    },
    daily: daily.map((r) => ({
      adAccountId: r.adAccountId,
      date: r.date,
      campaignId: r.campaignId,
      adsetId: r.adsetId,
      adId: r.adId,
      spendAcct: r.spendAcct,
      impressions: r.impressions,
      reach: r.reach,
      clicks: r.clicks,
      linkClicks: r.linkClicks,
      landingPageViews: r.landingPageViews,
      viewContent: r.viewContent,
      addToCart: r.addToCart,
      initiateCheckout: r.initiateCheckout,
      purchases: r.purchases,
      purchaseValueAcct: r.purchaseValueAcct,
    })),
    finance,
    freshness: { metaInsights: metaIns, zrParcels, metaConfigured: Boolean(metaToken), zrConfigured: zr },
    automation: {
      settings: { globalEnabled: auto.globalEnabled, killSwitch: auto.killSwitch, dryRun: auto.dryRun, scope: auto.scope },
      overrides: overrides.map((o) => ({ adId: o.adId, kind: o.kind })),
      recentActions: actions.map((a) => ({ adId: a.adId, action: a.action, outcome: a.outcome, createdAt: a.createdAt.toISOString() })),
      previousFailures,
    },
  };
}

/** Previous period of the same length, ending the day before `from`. */
export function defaultComparison(from: string, to: string) {
  const len = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
  return { compareFrom: addDays(from, -len), compareTo: addDays(from, -1) };
}

// ------------------------------------------------------------ runs

async function ensureRule(d: DbOrTx) {
  const [r] = await d.select().from(automationRules).where(eq(automationRules.name, "pause_ad_above_break_even")).limit(1);
  if (r) return r.id;
  const [n] = await d
    .insert(automationRules)
    .values({ name: "pause_ad_above_break_even", enabled: false, config: { description: "Pause d’une publicité dont le CPA bas dépasse le seuil de rentabilité, après N évaluations consécutives (désactivée)" } })
    .returning({ id: automationRules.id });
  return n.id;
}

export async function createIntelligenceRun(p: { from: string; to: string; compareFrom?: string; compareTo?: string }, actor: AuditActor, now = new Date()) {
  const db = await getDb();
  const cmp = p.compareFrom && p.compareTo ? { compareFrom: p.compareFrom, compareTo: p.compareTo } : defaultComparison(p.from, p.to);
  const started = Date.now();
  return db.transaction(async (tx) => {
    const dataset = await loadIntelDataset(tx, { from: p.from, to: p.to, ...cmp }, now);
    const result = computeIntelligence(dataset);
    const proposals = evaluateAutomation(dataset, result);
    const outputs = { result, automation: proposals };
    const snap = await freezeSnapshot(tx, {
      kind: "intelligence",
      periodFrom: p.from,
      periodTo: p.to,
      timezone: REPORT_TZ,
      engineVersion: INTELLIGENCE_ENGINE_VERSION,
      config: { settings: dataset.settings, settingsVersion: dataset.settingsVersion },
      dataset,
      outputs,
      generatedAt: now,
      generatedBy: actor.id,
    });
    const [run] = await tx
      .insert(intelligenceRuns)
      .values({
        periodFrom: p.from,
        periodTo: p.to,
        comparisonFrom: cmp.compareFrom,
        comparisonTo: cmp.compareTo,
        timezone: REPORT_TZ,
        engineVersion: INTELLIGENCE_ENGINE_VERSION,
        settingsVersion: dataset.settingsVersion,
        config: dataset.settings as never,
        inputsHash: snap.inputsHash,
        snapshotId: snap.id,
        freshness: result.freshness as never,
        status: "succeeded",
        durationMs: Date.now() - started,
        requestedBy: actor.id,
      })
      .returning();
    if (result.recommendations.length) {
      await tx.insert(recommendations).values(
        result.recommendations.map((r) => ({
          runId: run.id,
          entityLevel: r.entityLevel,
          entityId: r.entityId,
          type: r.type,
          priority: r.priority,
          confidence: r.confidence,
          findingKind: r.findingKind,
          title: r.title,
          reasoning: r.reasoning,
          nextStep: r.nextStep,
          limitations: [...r.limitations, ...r.missing.map((m) => `Manquant : ${m}`)],
          metrics: { ...r.metrics, entityName: r.entityName } as never,
          comparison: r.comparison as never,
          calculation: r.calculation as never,
        })),
      );
    }
    const ruleId = await ensureRule(tx);
    for (const pr of proposals) {
      const [ev] = await tx
        .insert(automationEvaluations)
        .values({ ruleId, adId: pr.adId, windowFrom: result.window.from, windowTo: result.window.to, passed: pr.passed, consecutiveFailures: pr.consecutiveFailures, detail: { guards: pr.guards, reason: pr.reason } as never, runId: run.id })
        .returning({ id: automationEvaluations.id });
      if (pr.outcome !== "none") {
        await tx.insert(automationActions).values({ adId: pr.adId, action: pr.action, origin: "rule", outcome: pr.outcome, ruleId, evaluationId: ev.id, guards: pr.guards as never, context: { runId: run.id, reason: pr.reason } as never, actorId: actor.id });
      }
    }
    await audit(tx, actor, "intelligence.run", { type: "intelligence_run", id: run.id }, { after: { from: p.from, to: p.to, recommendations: result.recommendations.length, inputsHash: snap.inputsHash } });
    return { run: { id: run.id, inputsHash: snap.inputsHash, outputsHash: snap.outputsHash, snapshotId: snap.id, createdAt: run.createdAt.toISOString() }, result, automation: proposals };
  });
}

export async function getRunWithRecommendations(id: string) {
  const db = await getDb();
  const [run] = await db.select().from(intelligenceRuns).where(eq(intelligenceRuns.id, id));
  if (!run) throw new AppError("NOT_FOUND", "Intelligence run not found");
  const recs = await db.select().from(recommendations).where(eq(recommendations.runId, id)).orderBy(asc(recommendations.createdAt), asc(recommendations.id));
  return { run, recommendations: recs };
}

export async function listRuns(limit = 50) {
  const db = await getDb();
  return db.select().from(intelligenceRuns).orderBy(desc(intelligenceRuns.createdAt)).limit(limit);
}

export async function setRecommendationStatus(id: string, status: "acknowledged" | "dismissed" | "open", actor: AuditActor) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [r] = await tx.update(recommendations).set({ status, statusChangedBy: actor.id, statusChangedAt: new Date() }).where(eq(recommendations.id, id)).returning();
    if (!r) throw new AppError("NOT_FOUND", "Recommendation not found");
    await audit(tx, actor, "recommendation.status", { type: "recommendation", id }, { after: { status } });
    return r;
  });
}

export async function verifyIntelligenceRun(id: string) {
  const db = await getDb();
  const { run } = await getRunWithRecommendations(id);
  if (!run.snapshotId) throw new AppError("CONFLICT", "No snapshot for this run");
  const { snapshot, dataset } = await loadSnapshot<IntelDataset>(db, run.snapshotId);
  if (snapshot.engineVersion !== INTELLIGENCE_ENGINE_VERSION) return { reproducible: null, reason: "engine_version_changed", storedEngineVersion: snapshot.engineVersion };
  const result = computeIntelligence(dataset);
  const outputs = { result, automation: evaluateAutomation(dataset, result) };
  const outputsHash = hashOf(outputs);
  return { reproducible: outputsHash === snapshot.outputsHash, inputsHash: snapshot.inputsHash, outputsHash, storedOutputsHash: snapshot.outputsHash };
}

/** Frozen dataset + recomputed outputs of a run (used by the exports). */
export async function runOutputs(id: string) {
  const db = await getDb();
  const { run, recommendations: recs } = await getRunWithRecommendations(id);
  if (!run.snapshotId) throw new AppError("CONFLICT", "No snapshot for this run");
  const { snapshot, dataset } = await loadSnapshot<IntelDataset>(db, run.snapshotId);
  const result = computeIntelligence(dataset);
  const automation = evaluateAutomation(dataset, result);
  if (hashOf({ result, automation }) !== snapshot.outputsHash) throw new AppError("CONFLICT", "Run outputs are not reproducible with this engine version");
  return { run, snapshot, dataset, result, automation, recommendations: recs };
}
