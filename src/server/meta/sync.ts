import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { metaAdAccounts, metaAds, metaAdsets, metaCampaigns, metaCreatives, metaInsightSnapshots, metaInsightsBreakdowns, metaInsightsDaily } from "../db/schema-meta";
import { syncErrors, syncRuns } from "../db/schema-system";
import { getSettings, readSecret, setSecret } from "../integrations/store";
import { AppError } from "../lib/errors";
import { log } from "../lib/logger";
import type { AuditActor } from "../services/audit";
import { MetaApiError, MetaClient, type MetaClientOptions } from "./client";
import {
  adAccountSchema,
  adSchema,
  adsetSchema,
  asyncJobSchema,
  asyncStatusSchema,
  campaignSchema,
  creativeSchema,
  decimal4,
  insightRowSchema,
  int,
  meSchema,
  minorToMajor,
  page,
  permissionsSchema,
  pickAction,
  type InsightRow,
} from "./schemas";

/*
 * Meta Marketing API synchronisation (READ-ONLY: nothing is ever created,
 * edited or paused at Meta here). Every run is logged in sync_runs /
 * sync_errors — the source of the data-freshness indicators.
 *
 * Meta-attributed results (purchases, values) are stored as reported and are
 * NEVER treated as backend orders or business profitability.
 */

export const REQUIRED_SCOPES = ["ads_read"];

// ------------------------------------------------------------ token

/** Validates a System User token (GET /me + /me/permissions) and stores it encrypted with its facts. */
export async function saveSystemUserToken(token: string, actor: AuditActor, opts?: MetaClientOptions) {
  const client = new MetaClient(token, { ...opts, maxRetries: 1 });
  const me = await client.get("me", { fields: "id,name" }, meSchema);
  const perms = await client.get("me/permissions", {}, permissionsSchema);
  const granted = perms.data.filter((p) => p.status === "granted").map((p) => p.permission);
  const missing = REQUIRED_SCOPES.filter((s) => !granted.includes(s));
  if (missing.length) throw new AppError("VALIDATION", "Missing Meta permissions", { fields: { token: "missing_scope" }, missing });
  await setSecret("meta", "system_user_token", token, actor, { metaUserId: me.id, name: me.name ?? null, scopes: granted, checkedAt: new Date().toISOString() });
  return { metaUserId: me.id, name: me.name ?? null, scopes: granted };
}

async function client(opts?: MetaClientOptions) {
  const token = await readSecret("meta", "system_user_token");
  if (!token) throw new AppError("NOT_CONFIGURED", "Meta token is not configured");
  return new MetaClient(token, opts);
}

// ------------------------------------------------------------ run log

type Scope = "accounts" | "entities" | "insights_daily" | "breakdowns";

async function startRun(scope: Scope, trigger: string, actor: AuditActor, range?: { from: string; to: string }, accountRef?: string) {
  const db = await getDb();
  const [r] = await db
    .insert(syncRuns)
    .values({
      provider: "meta",
      scope,
      trigger,
      startedBy: actor.id,
      rangeFrom: range ? new Date(`${range.from}T00:00:00Z`) : null,
      rangeTo: range ? new Date(`${range.to}T00:00:00Z`) : null,
      summary: accountRef ? { account: accountRef } : {},
    })
    .returning({ id: syncRuns.id });
  return r.id;
}

async function endRun(runId: string, c: MetaClient, status: "succeeded" | "partial" | "failed", counts: { read: number; written: number }, summary: Record<string, unknown>, err?: unknown) {
  const db = await getDb();
  if (err) {
    const e = err instanceof MetaApiError ? err : null;
    await db.insert(syncErrors).values({
      syncRunId: runId,
      category: e?.category ?? (err instanceof AppError ? String(err.details?.category ?? "unknown") : "unknown"),
      message: String((err as Error).message ?? err).slice(0, 500),
      upstreamRef: e?.graph?.fbtrace_id ?? null,
      context: e ? { code: e.graph?.code ?? null, subcode: e.graph?.error_subcode ?? null, status: e.httpStatus } : {},
    });
  }
  await db
    .update(syncRuns)
    .set({ status, apiCalls: c.calls, itemsRead: counts.read, itemsWritten: counts.written, errorCount: err ? 1 : 0, summary: { ...summary, usagePct: c.usage.maxPct }, finishedAt: new Date() })
    .where(eq(syncRuns.id, runId));
}

const statusOf = (err: unknown) => (err instanceof MetaApiError && err.category === "rate_limit" ? "partial" : "failed");

async function selectedAccounts(accountId?: string) {
  const db = await getDb();
  const rows = await db.select().from(metaAdAccounts).where(eq(metaAdAccounts.isSelected, true));
  return accountId ? rows.filter((a) => a.id === accountId) : rows;
}

const ts = (v: string | null | undefined) => (v ? new Date(v) : null);

// ------------------------------------------------------------ accounts

/** Accounts reachable with the token (for the admin to register). */
export async function discoverAdAccounts(opts?: MetaClientOptions) {
  const c = await client(opts);
  const out = [];
  for await (const batch of c.paged("me/adaccounts", { fields: "id,account_id,name,currency,timezone_name,account_status", limit: 100 }, page(adAccountSchema), 20)) out.push(...batch);
  return out;
}

/** Refreshes name / Meta-reported currency / timezone / status. The admin-configured currency is NEVER overwritten. */
export async function syncAccounts(trigger: string, actor: AuditActor, opts?: MetaClientOptions) {
  const c = await client(opts);
  const runId = await startRun("accounts", trigger, actor);
  const db = await getDb();
  let read = 0;
  const mismatches: string[] = [];
  try {
    for (const acc of await selectedAccounts()) {
      const a = await c.get(acc.metaAccountId, { fields: "id,account_id,name,currency,timezone_name,account_status" }, adAccountSchema);
      read++;
      await db
        .update(metaAdAccounts)
        .set({ name: a.name ?? acc.name, metaReportedCurrency: a.currency ?? null, timezoneName: a.timezone_name ?? null, accountStatus: a.account_status ?? null, raw: a as never, lastSyncedAt: new Date() })
        .where(eq(metaAdAccounts.id, acc.id));
      if (acc.configuredCurrency && a.currency && acc.configuredCurrency !== a.currency) mismatches.push(acc.metaAccountId);
    }
    await endRun(runId, c, "succeeded", { read, written: read }, { currencyMismatch: mismatches });
    return { accounts: read, currencyMismatch: mismatches };
  } catch (err) {
    await endRun(runId, c, statusOf(err), { read, written: read }, {}, err);
    throw err;
  }
}

// ------------------------------------------------------------ entities

export async function syncEntities(trigger: string, actor: AuditActor, opts?: MetaClientOptions & { accountId?: string }) {
  const c = await client(opts);
  const db = await getDb();
  const result: Record<string, number> = {};
  for (const acc of await selectedAccounts(opts?.accountId)) {
    const runId = await startRun("entities", trigger, actor, undefined, acc.metaAccountId);
    const cur = acc.metaReportedCurrency ?? acc.configuredCurrency;
    let read = 0;
    const now = new Date();
    try {
      for await (const batch of c.paged(`${acc.metaAccountId}/campaigns`, { fields: "id,name,status,effective_status,objective,buying_type,daily_budget,lifetime_budget,bid_strategy,created_time,updated_time", limit: 200 }, page(campaignSchema))) {
        for (const x of batch) {
          const v = {
            adAccountId: acc.id,
            name: x.name ?? null,
            status: x.status ?? null,
            effectiveStatus: x.effective_status ?? null,
            objective: x.objective ?? null,
            buyingType: x.buying_type ?? null,
            dailyBudgetAcct: minorToMajor(x.daily_budget, cur),
            lifetimeBudgetAcct: minorToMajor(x.lifetime_budget, cur),
            bidStrategy: x.bid_strategy ?? null,
            raw: x as never,
            metaCreatedTime: ts(x.created_time),
            metaUpdatedTime: ts(x.updated_time),
            lastSyncedAt: now,
          };
          await db.insert(metaCampaigns).values({ id: x.id, ...v }).onConflictDoUpdate({ target: metaCampaigns.id, set: v });
          read++;
        }
      }
      for await (const batch of c.paged(`${acc.metaAccountId}/adsets`, { fields: "id,name,campaign_id,status,effective_status,optimization_goal,billing_event,daily_budget,lifetime_budget,targeting,created_time,updated_time", limit: 200 }, page(adsetSchema))) {
        for (const x of batch) {
          const v = {
            adAccountId: acc.id,
            campaignId: x.campaign_id,
            name: x.name ?? null,
            status: x.status ?? null,
            effectiveStatus: x.effective_status ?? null,
            optimizationGoal: x.optimization_goal ?? null,
            billingEvent: x.billing_event ?? null,
            dailyBudgetAcct: minorToMajor(x.daily_budget, cur),
            lifetimeBudgetAcct: minorToMajor(x.lifetime_budget, cur),
            targeting: (x.targeting ?? null) as never,
            raw: x as never,
            metaCreatedTime: ts(x.created_time),
            metaUpdatedTime: ts(x.updated_time),
            lastSyncedAt: now,
          };
          await db.insert(metaAdsets).values({ id: x.id, ...v }).onConflictDoUpdate({ target: metaAdsets.id, set: v });
          read++;
        }
      }
      for await (const batch of c.paged(`${acc.metaAccountId}/ads`, { fields: "id,name,adset_id,campaign_id,status,effective_status,creative{id},created_time,updated_time", limit: 200 }, page(adSchema))) {
        for (const x of batch) {
          const v = {
            adAccountId: acc.id,
            adsetId: x.adset_id,
            campaignId: x.campaign_id,
            creativeId: x.creative?.id ?? null,
            name: x.name ?? null,
            status: x.status ?? null,
            effectiveStatus: x.effective_status ?? null,
            raw: x as never,
            metaCreatedTime: ts(x.created_time),
            metaUpdatedTime: ts(x.updated_time),
            lastSyncedAt: now,
          };
          await db.insert(metaAds).values({ id: x.id, ...v }).onConflictDoUpdate({ target: metaAds.id, set: v });
          read++;
        }
      }
      for await (const batch of c.paged(`${acc.metaAccountId}/adcreatives`, { fields: "id,name,title,body,image_hash,video_id,thumbnail_url,call_to_action_type,object_story_spec,status", limit: 100 }, page(creativeSchema))) {
        for (const x of batch) {
          const v = {
            adAccountId: acc.id,
            name: x.name ?? null,
            status: x.status ?? null,
            title: x.title ?? null,
            body: x.body ?? null,
            imageHash: x.image_hash ?? null,
            videoId: x.video_id ?? null,
            thumbnailUrl: x.thumbnail_url ?? null,
            callToAction: x.call_to_action_type ?? null,
            specDigest: x.object_story_spec ? createHash("sha256").update(JSON.stringify(x.object_story_spec)).digest("hex") : null,
            raw: x as never,
            lastSyncedAt: now,
          };
          await db.insert(metaCreatives).values({ id: x.id, ...v }).onConflictDoUpdate({ target: metaCreatives.id, set: v });
          read++;
        }
      }
      await endRun(runId, c, "succeeded", { read, written: read }, { account: acc.metaAccountId });
      result[acc.metaAccountId] = read;
    } catch (err) {
      await endRun(runId, c, statusOf(err), { read, written: read }, { account: acc.metaAccountId }, err);
      throw err;
    }
  }
  return result;
}

// ------------------------------------------------------------ insights

const INSIGHT_FIELDS = "ad_id,adset_id,campaign_id,date_start,date_stop,spend,impressions,reach,frequency,clicks,inline_link_clicks,actions,action_values";
export const BREAKDOWNS = ["age,gender", "publisher_platform,platform_position", "device_platform", "region"] as const;

/** PURE: one Meta insight row → our metric columns (Meta-attributed values, account currency). */
export function metricsOf(r: InsightRow) {
  return {
    spendAcct: decimal4(r.spend),
    impressions: int(r.impressions),
    reach: r.reach ? int(r.reach) : null,
    frequency: r.frequency ? decimal4(r.frequency) : null,
    clicks: int(r.clicks),
    linkClicks: int(r.inline_link_clicks),
    landingPageViews: int(pickAction(r.actions, "landing_page_view")),
    viewContent: int(pickAction(r.actions, "view_content")),
    addToCart: int(pickAction(r.actions, "add_to_cart")),
    initiateCheckout: int(pickAction(r.actions, "initiate_checkout")),
    purchases: int(pickAction(r.actions, "purchase")),
    purchaseValueAcct: decimal4(pickAction(r.action_values, "purchase")),
    actions: (r.actions ?? null) as never,
    actionValues: (r.action_values ?? null) as never,
  };
}

/** Days between two ISO dates (inclusive). */
const spanDays = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;

/**
 * Fetches insights rows for a range: synchronous paging for short ranges,
 * an ASYNC report (POST → poll → read) above `asyncAboveDays`.
 */
async function* insightRows(c: MetaClient, accountRef: string, params: Record<string, string | number>, from: string, to: string, opts: { asyncAboveDays?: number; pollMs?: number; maxPolls?: number; sleep?: (ms: number) => Promise<void> }) {
  if (spanDays(from, to) <= (opts.asyncAboveDays ?? 31)) {
    for await (const batch of c.paged(`${accountRef}/insights`, { ...params, limit: 500 }, page(insightRowSchema))) yield batch;
    return;
  }
  const job = await c.post(`${accountRef}/insights`, params, asyncJobSchema);
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  for (let i = 0; ; i++) {
    const st = await c.get(job.report_run_id, { fields: "id,async_status,async_percent_completion" }, asyncStatusSchema);
    if (st.async_status === "Job Completed") break;
    if (st.async_status === "Job Failed" || st.async_status === "Job Skipped") throw new MetaApiError(`Meta async report ${st.async_status}`, "upstream", null, 200);
    if (i >= (opts.maxPolls ?? 60)) throw new MetaApiError("Meta async report timed out", "upstream", null, 200);
    await sleep(opts.pollMs ?? 5000);
  }
  for await (const batch of c.paged(`${job.report_run_id}/insights`, { limit: 500 }, page(insightRowSchema))) yield batch;
}

export interface InsightSyncOptions extends MetaClientOptions {
  accountId?: string;
  from?: string;
  to?: string;
  /** default: settings.resyncDays (rolling re-sync: Meta revises recent days) */
  days?: number;
  asyncAboveDays?: number;
  pollMs?: number;
}

/** Today / N days ago as ISO dates in a timezone (default: the account's). */
export function isoDay(offsetDays: number, timeZone = "Africa/Algiers", now = new Date()) {
  const d = new Date(now.getTime() - offsetDays * 86_400_000);
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export async function syncInsights(trigger: string, actor: AuditActor, opts: InsightSyncOptions = {}) {
  const c = await client(opts);
  const db = await getDb();
  const { config } = await getSettings("meta");
  const attribution = config.attributionWindows.join(",");
  const out: Record<string, { rows: number; from: string; to: string }> = {};
  for (const acc of await selectedAccounts(opts.accountId)) {
    const tz = acc.timezoneName ?? config.reportingTimezone;
    const to = opts.to ?? isoDay(0, tz);
    const from = opts.from ?? isoDay((opts.days ?? config.resyncDays) - 1, tz);
    const runId = await startRun("insights_daily", trigger, actor, { from, to }, acc.metaAccountId);
    let read = 0;
    try {
      const params = {
        level: "ad",
        time_increment: 1,
        time_range: JSON.stringify({ since: from, until: to }),
        fields: INSIGHT_FIELDS,
        action_attribution_windows: JSON.stringify(config.attributionWindows),
      };
      for await (const batch of insightRows(c, acc.metaAccountId, params, from, to, { asyncAboveDays: opts.asyncAboveDays, pollMs: opts.pollMs, sleep: opts.sleep })) {
        for (const r of batch) {
          const m = metricsOf(r);
          const key = { adId: r.ad_id, date: r.date_start, attributionSetting: attribution };
          const v = { adAccountId: acc.id, adsetId: r.adset_id, campaignId: r.campaign_id, ...m, syncRunId: runId, syncedAt: new Date() };
          await db.insert(metaInsightsDaily).values({ ...key, ...v }).onConflictDoUpdate({ target: [metaInsightsDaily.adId, metaInsightsDaily.date, metaInsightsDaily.attributionSetting], set: v });
          // append-only history of what Meta reported at this sync (Meta revises recent days)
          await db.insert(metaInsightSnapshots).values({ syncRunId: runId, ...key, metrics: { ...m, actions: undefined, actionValues: undefined } });
          read++;
        }
      }
      await endRun(runId, c, "succeeded", { read, written: read }, { account: acc.metaAccountId, attribution, from, to });
      await db.update(metaAdAccounts).set({ lastSyncedAt: new Date() }).where(eq(metaAdAccounts.id, acc.id));
      out[acc.metaAccountId] = { rows: read, from, to };
    } catch (err) {
      await endRun(runId, c, statusOf(err), { read, written: read }, { account: acc.metaAccountId, attribution, from, to }, err);
      log.warn("meta_insights_sync_failed", { account: acc.metaAccountId, err });
      throw err;
    }
  }
  return out;
}

/** Breakdowns (age/gender, placement, device, region) — one request family per breakdown key. */
export async function syncBreakdowns(trigger: string, actor: AuditActor, opts: InsightSyncOptions = {}) {
  const c = await client(opts);
  const db = await getDb();
  const { config } = await getSettings("meta");
  const attribution = config.attributionWindows.join(",");
  const out: Record<string, number> = {};
  for (const acc of await selectedAccounts(opts.accountId)) {
    const tz = acc.timezoneName ?? config.reportingTimezone;
    const to = opts.to ?? isoDay(0, tz);
    const from = opts.from ?? isoDay((opts.days ?? config.resyncDays) - 1, tz);
    const runId = await startRun("breakdowns", trigger, actor, { from, to }, acc.metaAccountId);
    let read = 0;
    try {
      for (const key of BREAKDOWNS) {
        const params = {
          level: "ad",
          time_increment: 1,
          time_range: JSON.stringify({ since: from, until: to }),
          fields: INSIGHT_FIELDS,
          breakdowns: key,
          action_attribution_windows: JSON.stringify(config.attributionWindows),
        };
        for await (const batch of insightRows(c, acc.metaAccountId, params, from, to, { asyncAboveDays: opts.asyncAboveDays, pollMs: opts.pollMs, sleep: opts.sleep })) {
          for (const r of batch) {
            const value = key
              .split(",")
              .map((k) => String((r as Record<string, unknown>)[k] ?? "unknown"))
              .join("|");
            const pk = { adId: r.ad_id, date: r.date_start, attributionSetting: attribution, breakdownKey: key, breakdownValue: value.slice(0, 200) };
            const v = { adAccountId: acc.id, ...metricsOf(r), syncedAt: new Date() };
            await db
              .insert(metaInsightsBreakdowns)
              .values({ ...pk, ...v })
              .onConflictDoUpdate({
                target: [metaInsightsBreakdowns.adId, metaInsightsBreakdowns.date, metaInsightsBreakdowns.attributionSetting, metaInsightsBreakdowns.breakdownKey, metaInsightsBreakdowns.breakdownValue],
                set: v,
              });
            read++;
          }
        }
      }
      await endRun(runId, c, "succeeded", { read, written: read }, { account: acc.metaAccountId, from, to });
      out[acc.metaAccountId] = read;
    } catch (err) {
      await endRun(runId, c, statusOf(err), { read, written: read }, { account: acc.metaAccountId, from, to }, err);
      throw err;
    }
  }
  return out;
}

// ------------------------------------------------------------ freshness

/** Latest successful run per (provider, scope) — the data-freshness indicator shown everywhere. */
export async function freshness(staleAfterHours = 26) {
  const db = await getDb();
  const rowsOf = <T>(r: unknown) => (Array.isArray(r) ? (r as T[]) : (r as { rows: T[] }).rows);
  // sequential on purpose: one connection (PGlite) must not interleave raw queries
  const ok = await db.execute(sql`select provider::text as provider, scope, max(finished_at) as at from sync_runs where status = 'succeeded' group by 1, 2`);
  const last = await db.execute(sql`select provider::text as provider, scope, status from sync_runs order by created_at desc limit 5000`);
  const okRows = rowsOf<{ provider: string; scope: string; at: Date | string | null }>(ok);
  const now = Date.now();
  const latest = new Map<string, { provider: string; scope: string; status: string }>();
  for (const r of rowsOf<{ provider: string; scope: string; status: string }>(last)) if (!latest.has(`${r.provider}:${r.scope}`)) latest.set(`${r.provider}:${r.scope}`, r);
  return [...latest.values()].sort((a, b) => `${a.provider}${a.scope}`.localeCompare(`${b.provider}${b.scope}`)).map((r) => {
    const hit = okRows.find((o) => o.provider === r.provider && o.scope === r.scope);
    const at = hit?.at ? new Date(hit.at) : null;
    const ageHours = at ? Math.round(((now - at.getTime()) / 3_600_000) * 10) / 10 : null;
    return { provider: r.provider, scope: r.scope, lastSuccessAt: at?.toISOString() ?? null, lastStatus: r.status, ageHours, stale: ageHours === null || ageHours > staleAfterHours };
  });
}

export async function recentRuns(limit = 50) {
  const db = await getDb();
  return db.select().from(syncRuns).orderBy(desc(syncRuns.startedAt)).limit(limit);
}

export async function runErrors(runId: string) {
  const db = await getDb();
  return db.select().from(syncErrors).where(and(eq(syncErrors.syncRunId, runId)));
}
