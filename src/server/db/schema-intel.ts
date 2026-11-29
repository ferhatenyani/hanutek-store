import { sql } from "drizzle-orm";
import { boolean, check, customType, date, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, ts, users } from "./schema";

/*
 * Intelligence engine, automation readiness and frozen reports. Tables are
 * created now (M1) so later milestones only add behaviour; M5 may extend them.
 * Automation ships DISABLED (global off, dry-run on, ad-level scope only).
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** Versioned engine configuration (break-even inputs, minimum samples, windows, cooldowns…). */
export const intelligenceSettings = pgTable(
  "intelligence_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    version: integer("version").notNull(),
    config: jsonb("config").notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("intelligence_settings_version_uq").on(t.version)],
);

export const intelligenceRuns = pgTable(
  "intelligence_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    periodFrom: date("period_from", { mode: "string" }).notNull(),
    periodTo: date("period_to", { mode: "string" }).notNull(),
    comparisonFrom: date("comparison_from", { mode: "string" }),
    comparisonTo: date("comparison_to", { mode: "string" }),
    timezone: text("timezone").notNull(),
    engineVersion: text("engine_version").notNull(),
    settingsVersion: integer("settings_version"),
    config: jsonb("config").notNull(),
    inputsHash: text("inputs_hash").notNull(),
    snapshotId: uuid("snapshot_id"),
    freshness: jsonb("freshness").notNull().default({}),
    status: text("status").notNull(), // succeeded | failed
    durationMs: integer("duration_ms"),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("intelligence_runs_period_idx").on(t.periodFrom, t.periodTo)],
);

export const recommendations = pgTable(
  "recommendations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id")
      .notNull()
      .references(() => intelligenceRuns.id, { onDelete: "cascade" }),
    entityLevel: text("entity_level").notNull(), // account | campaign | adset | ad | creative | product | order_cohort
    entityId: text("entity_id"),
    type: text("type").notNull(),
    priority: text("priority").notNull(), // high | medium | low
    confidence: text("confidence").notNull(), // high | medium | low | insufficient
    findingKind: text("finding_kind").notNull(), // confirmed | possible_explanation
    status: text("status").notNull().default("open"), // open | acknowledged | dismissed | expired
    /** French text rendered from templates; parameters kept for reproducibility. */
    title: text("title").notNull(),
    reasoning: text("reasoning").notNull(),
    nextStep: text("next_step").notNull(),
    limitations: jsonb("limitations").$type<string[]>().notNull().default([]),
    metrics: jsonb("metrics").notNull(),
    comparison: jsonb("comparison"),
    calculation: jsonb("calculation").notNull(),
    statusChangedBy: uuid("status_changed_by").references(() => users.id, { onDelete: "set null" }),
    statusChangedAt: ts("status_changed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("recommendations_run_idx").on(t.runId), index("recommendations_entity_idx").on(t.entityLevel, t.entityId)],
);

/** Singleton (id = 1). Defaults are the safe ones: everything off, dry-run on. */
export const automationSettings = pgTable(
  "automation_settings",
  {
    id: integer("id").primaryKey().default(1),
    globalEnabled: boolean("global_enabled").notNull().default(false),
    killSwitch: boolean("kill_switch").notNull().default(false),
    dryRun: boolean("dry_run").notNull().default(true),
    /** Only individual ads may ever be acted on. */
    scope: text("scope").notNull().default("ad"),
    updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [check("automation_singleton", sql`${t.id} = 1`), check("automation_scope_ad", sql`${t.scope} = 'ad'`)],
);

export const automationRules = pgTable("automation_rules", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  config: jsonb("config").notNull(),
  version: integer("version").notNull().default(1),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: createdAt(),
  retiredAt: ts("retired_at"),
});

export const automationEvaluations = pgTable(
  "automation_evaluations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ruleId: uuid("rule_id")
      .notNull()
      .references(() => automationRules.id, { onDelete: "cascade" }),
    adId: text("ad_id").notNull(),
    windowFrom: date("window_from", { mode: "string" }).notNull(),
    windowTo: date("window_to", { mode: "string" }).notNull(),
    passed: boolean("passed").notNull(),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    detail: jsonb("detail").notNull(),
    runId: uuid("run_id").references(() => intelligenceRuns.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("automation_eval_ad_idx").on(t.ruleId, t.adId, t.createdAt)],
);

export const automationEntityOverrides = pgTable(
  "automation_entity_overrides",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adId: text("ad_id").notNull(),
    kind: text("kind").notNull(), // never_auto_pause | manual_hold
    reason: text("reason"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    removedAt: ts("removed_at"),
  },
  (t) => [uniqueIndex("automation_override_live_uq").on(t.adId, t.kind).where(sql`${t.removedAt} is null`)],
);

/** Every proposed / simulated / executed / refused action, with full context. */
export const automationActions = pgTable(
  "automation_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    adId: text("ad_id").notNull(),
    action: text("action").notNull(), // pause_ad | resume_ad
    origin: text("origin").notNull(), // rule | manual
    outcome: text("outcome").notNull(), // proposed | dry_run | executed | skipped_guard | failed
    ruleId: uuid("rule_id").references(() => automationRules.id, { onDelete: "set null" }),
    evaluationId: uuid("evaluation_id").references(() => automationEvaluations.id, { onDelete: "set null" }),
    guards: jsonb("guards").notNull().default({}),
    context: jsonb("context").notNull().default({}),
    error: text("error"),
    actorId: uuid("actor_id").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("automation_actions_ad_idx").on(t.adId, t.createdAt)],
);

// ---------------------------------------------------------------- frozen reports

/**
 * Immutable: the canonical input dataset of a report (gzip), its sha256, the
 * engine version and config. Regenerating creates a NEW snapshot; rows are
 * never updated or deleted by the application.
 */
export const reportSnapshots = pgTable(
  "report_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: text("kind").notNull(), // intelligence | profit | combined
    periodFrom: date("period_from", { mode: "string" }).notNull(),
    periodTo: date("period_to", { mode: "string" }).notNull(),
    timezone: text("timezone").notNull(),
    engineVersion: text("engine_version").notNull(),
    config: jsonb("config").notNull(),
    datasetGz: bytea("dataset_gz").notNull(),
    inputsHash: text("inputs_hash").notNull(),
    outputsHash: text("outputs_hash"),
    previousSnapshotId: uuid("previous_snapshot_id"),
    generatedAt: ts("generated_at").notNull(),
    generatedBy: uuid("generated_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [index("report_snapshots_period_idx").on(t.kind, t.periodFrom, t.periodTo)],
);

export const reportArtifacts = pgTable(
  "report_artifacts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => reportSnapshots.id, { onDelete: "restrict" }),
    format: text("format").notNull(), // md | xlsx
    fileName: text("file_name").notNull(),
    bytes: bytea("bytes").notNull(),
    sha256: text("sha256").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("report_artifacts_format_uq").on(t.snapshotId, t.format)],
);
