import { sql } from "drizzle-orm";
import { bigint, boolean, check, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, orders, ts, updatedAt, users } from "./schema";
import { syncRuns } from "./schema-system";

/*
 * Meta advertising data. Every amount suffixed `_acct` is in the AD ACCOUNT's
 * currency (numeric, exact decimal string). DZD values are never stored here:
 * they are computed with the manually entered, per-account exchange rates.
 */

const acct = (name: string) => numeric(name, { precision: 16, scale: 4 });

export const metaAdAccounts = pgTable(
  "meta_ad_accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** "act_1234567890" */
    metaAccountId: text("meta_account_id").notNull(),
    name: text("name").notNull(),
    /** Currency configured by an admin (ISO 4217). No default: never assumed. */
    configuredCurrency: text("configured_currency"),
    /** Currency reported by the Meta API — used only to warn on mismatch. */
    metaReportedCurrency: text("meta_reported_currency"),
    timezoneName: text("timezone_name"),
    accountStatus: integer("account_status"),
    isSelected: boolean("is_selected").notNull().default(true),
    raw: jsonb("raw"),
    lastSyncedAt: ts("last_synced_at"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("meta_ad_accounts_meta_id_uq").on(t.metaAccountId)],
);

/** Append-only: which currency an account uses from which date (audited). */
export const adAccountCurrencyHistory = pgTable(
  "ad_account_currency_history",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: uuid("ad_account_id")
      .notNull()
      .references(() => metaAdAccounts.id, { onDelete: "cascade" }),
    currency: text("currency").notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("ad_currency_hist_idx").on(t.adAccountId, t.effectiveFrom)],
);

/**
 * Manual exchange rates, PER AD ACCOUNT: "1 <currency> = rate_dzd DZD" from
 * effective_from. Append-only: a correction is a new row with supersedes_id.
 * Never fetched automatically, never hard-coded.
 */
export const fxRates = pgTable(
  "fx_rates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adAccountId: uuid("ad_account_id")
      .notNull()
      .references(() => metaAdAccounts.id, { onDelete: "restrict" }),
    currency: text("currency").notNull(),
    rateDzd: numeric("rate_dzd", { precision: 18, scale: 6 }).notNull(),
    effectiveFrom: date("effective_from", { mode: "string" }).notNull(),
    note: text("note"),
    supersedesId: uuid("supersedes_id"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("fx_rates_lookup_idx").on(t.adAccountId, t.currency, t.effectiveFrom),
    // a rate can be corrected (superseded) only once; corrections chain
    uniqueIndex("fx_rates_supersedes_uq").on(t.supersedesId).where(sql`${t.supersedesId} is not null`),
    check("fx_rates_positive", sql`${t.rateDzd} > 0`),
    check("fx_rates_currency_fmt", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

// ---------------------------------------------------------------- entities (filled by the M3 sync)

const entityCommon = {
  name: text("name"),
  status: text("status"),
  effectiveStatus: text("effective_status"),
  raw: jsonb("raw"),
  metaCreatedTime: ts("meta_created_time"),
  metaUpdatedTime: ts("meta_updated_time"),
  firstSeenAt: ts("first_seen_at").notNull().defaultNow(),
  lastSyncedAt: ts("last_synced_at").notNull().defaultNow(),
};

export const metaCampaigns = pgTable(
  "meta_campaigns",
  {
    id: text("id").primaryKey(), // Meta id
    adAccountId: uuid("ad_account_id")
      .notNull()
      .references(() => metaAdAccounts.id, { onDelete: "cascade" }),
    objective: text("objective"),
    buyingType: text("buying_type"),
    dailyBudgetAcct: acct("daily_budget_acct"),
    lifetimeBudgetAcct: acct("lifetime_budget_acct"),
    bidStrategy: text("bid_strategy"),
    ...entityCommon,
  },
  (t) => [index("meta_campaigns_account_idx").on(t.adAccountId)],
);

export const metaAdsets = pgTable(
  "meta_adsets",
  {
    id: text("id").primaryKey(),
    campaignId: text("campaign_id").notNull(),
    adAccountId: uuid("ad_account_id")
      .notNull()
      .references(() => metaAdAccounts.id, { onDelete: "cascade" }),
    optimizationGoal: text("optimization_goal"),
    billingEvent: text("billing_event"),
    dailyBudgetAcct: acct("daily_budget_acct"),
    lifetimeBudgetAcct: acct("lifetime_budget_acct"),
    targeting: jsonb("targeting"),
    ...entityCommon,
  },
  (t) => [index("meta_adsets_campaign_idx").on(t.campaignId)],
);

export const metaCreatives = pgTable("meta_creatives", {
  id: text("id").primaryKey(),
  adAccountId: uuid("ad_account_id")
    .notNull()
    .references(() => metaAdAccounts.id, { onDelete: "cascade" }),
  title: text("title"),
  body: text("body"),
  imageHash: text("image_hash"),
  videoId: text("video_id"),
  thumbnailUrl: text("thumbnail_url"),
  callToAction: text("call_to_action"),
  /** sha256 of object_story_spec — detects creative changes. */
  specDigest: text("spec_digest"),
  ...entityCommon,
});

export const metaAds = pgTable(
  "meta_ads",
  {
    id: text("id").primaryKey(),
    adsetId: text("adset_id").notNull(),
    campaignId: text("campaign_id").notNull(),
    adAccountId: uuid("ad_account_id")
      .notNull()
      .references(() => metaAdAccounts.id, { onDelete: "cascade" }),
    creativeId: text("creative_id"),
    ...entityCommon,
  },
  (t) => [index("meta_ads_adset_idx").on(t.adsetId), index("meta_ads_campaign_idx").on(t.campaignId)],
);

// ---------------------------------------------------------------- performance

const metrics = {
  spendAcct: acct("spend_acct").notNull().default("0"),
  impressions: bigint("impressions", { mode: "number" }).notNull().default(0),
  reach: bigint("reach", { mode: "number" }),
  frequency: numeric("frequency", { precision: 10, scale: 4 }),
  clicks: bigint("clicks", { mode: "number" }).notNull().default(0),
  linkClicks: bigint("link_clicks", { mode: "number" }).notNull().default(0),
  landingPageViews: bigint("landing_page_views", { mode: "number" }).notNull().default(0),
  viewContent: integer("view_content").notNull().default(0),
  addToCart: integer("add_to_cart").notNull().default(0),
  initiateCheckout: integer("initiate_checkout").notNull().default(0),
  /** Meta-ATTRIBUTED purchases — never confused with backend orders. */
  purchases: integer("purchases").notNull().default(0),
  purchaseValueAcct: acct("purchase_value_acct").notNull().default("0"),
  actions: jsonb("actions"),
  actionValues: jsonb("action_values"),
};

export const metaInsightsDaily = pgTable(
  "meta_insights_daily",
  {
    adId: text("ad_id").notNull(),
    /** Calendar day in the AD ACCOUNT's timezone. */
    date: date("date", { mode: "string" }).notNull(),
    attributionSetting: text("attribution_setting").notNull(),
    adAccountId: uuid("ad_account_id")
      .notNull()
      .references(() => metaAdAccounts.id, { onDelete: "cascade" }),
    adsetId: text("adset_id").notNull(),
    campaignId: text("campaign_id").notNull(),
    ...metrics,
    syncRunId: uuid("sync_run_id").references(() => syncRuns.id, { onDelete: "set null" }),
    syncedAt: ts("synced_at").notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.adId, t.date, t.attributionSetting] }),
    index("meta_insights_account_date_idx").on(t.adAccountId, t.date),
    index("meta_insights_campaign_date_idx").on(t.campaignId, t.date),
  ],
);

export const metaInsightsBreakdowns = pgTable(
  "meta_insights_breakdowns",
  {
    adId: text("ad_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    attributionSetting: text("attribution_setting").notNull(),
    /** e.g. "age,gender" / "publisher_platform,platform_position" / "region" */
    breakdownKey: text("breakdown_key").notNull(),
    breakdownValue: text("breakdown_value").notNull(),
    adAccountId: uuid("ad_account_id")
      .notNull()
      .references(() => metaAdAccounts.id, { onDelete: "cascade" }),
    ...metrics,
    syncedAt: ts("synced_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.adId, t.date, t.attributionSetting, t.breakdownKey, t.breakdownValue] })],
);

/** Append-only: what Meta reported for an ad/day at each sync (Meta revises recent days). */
export const metaInsightSnapshots = pgTable(
  "meta_insight_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    syncRunId: uuid("sync_run_id")
      .notNull()
      .references(() => syncRuns.id, { onDelete: "cascade" }),
    adId: text("ad_id").notNull(),
    date: date("date", { mode: "string" }).notNull(),
    attributionSetting: text("attribution_setting").notNull(),
    metrics: jsonb("metrics").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("meta_snapshots_ad_date_idx").on(t.adId, t.date)],
);

// ---------------------------------------------------------------- tracking (M2)

/**
 * Conversions API outbox. A Purchase (= submitted COD order) can exist only
 * once per order: unique(order_id, event_name).
 */
export const capiEvents = pgTable(
  "capi_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    eventId: text("event_id").notNull(),
    eventName: text("event_name").notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    eventTime: ts("event_time").notNull(),
    /** Already-hashed user_data + custom_data, exactly as sent. */
    payload: jsonb("payload").notNull(),
    status: text("status").notNull().default("pending"), // pending | sent | failed | dead | skipped_no_consent
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
    lastError: text("last_error"),
    metaResponse: jsonb("meta_response"),
    testEventCode: text("test_event_code"),
    createdAt: createdAt(),
    sentAt: ts("sent_at"),
  },
  (t) => [
    uniqueIndex("capi_events_event_id_uq").on(t.eventId),
    uniqueIndex("capi_events_order_event_uq").on(t.orderId, t.eventName).where(sql`${t.orderId} is not null`),
    index("capi_events_dispatch_idx").on(t.status, t.nextAttemptAt),
  ],
);

/** Where a backend order came from (deterministic backend attribution, distinct from Meta attribution). */
export const orderAttributions = pgTable("order_attributions", {
  orderId: uuid("order_id")
    .primaryKey()
    .references(() => orders.id, { onDelete: "cascade" }),
  utmSource: text("utm_source"),
  utmMedium: text("utm_medium"),
  utmCampaign: text("utm_campaign"),
  utmContent: text("utm_content"),
  utmTerm: text("utm_term"),
  fbclid: text("fbclid"),
  fbc: text("fbc"),
  fbp: text("fbp"),
  landingPath: text("landing_path"),
  referrer: text("referrer"),
  firstTouchAt: ts("first_touch_at"),
  lastTouchAt: ts("last_touch_at"),
  consentMarketing: boolean("consent_marketing").notNull().default(false),
  metaCampaignId: text("meta_campaign_id"),
  metaAdsetId: text("meta_adset_id"),
  metaAdId: text("meta_ad_id"),
  createdAt: createdAt(),
});
