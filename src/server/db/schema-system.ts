import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { INTEGRATION_PROVIDERS } from "../../lib/domain";
import { createdAt, ts, updatedAt, users } from "./schema";

/*
 * Integrations, synchronisation logs and scheduled jobs.
 * Secrets are stored ONLY as AES-256-GCM ciphertext (src/server/lib/secrets.ts).
 */

export const integrationProviderEnum = pgEnum("integration_provider", INTEGRATION_PROVIDERS);

/**
 * Encrypted credentials. `kind` examples: meta "system_user_token" / "capi_token";
 * zr_express "api_key". At most one active (non-revoked) secret per (provider, kind).
 * Rows are never updated except to set revoked_at (rotation = revoke + insert).
 */
export const integrationSecrets = pgTable(
  "integration_secrets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: integrationProviderEnum("provider").notNull(),
    kind: text("kind").notNull(),
    ciphertext: text("ciphertext").notNull(),
    iv: text("iv").notNull(),
    tag: text("tag").notNull(),
    keyId: text("key_id").notNull(),
    /** Display only: last 4 characters. */
    last4: text("last4").notNull().default(""),
    /** Non-secret facts about the credential (scopes, expiry, token type). */
    metadata: jsonb("metadata").$type<Record<string, unknown>>().notNull().default({}),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    revokedAt: ts("revoked_at"),
    revokedBy: uuid("revoked_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("integration_secrets_active_uq").on(t.provider, t.kind).where(sql`${t.revokedAt} is null`)],
);

/** Non-secret integration configuration, validated per provider (src/server/integrations/settings.ts). */
export const integrationSettings = pgTable("integration_settings", {
  provider: integrationProviderEnum("provider").primaryKey(),
  enabled: boolean("enabled").notNull().default(false),
  config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: updatedAt(),
});

/** One synchronisation run against an external API (Meta, ZR Express). Drives data freshness. */
export const syncRuns = pgTable(
  "sync_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: integrationProviderEnum("provider").notNull(),
    /** e.g. "catalog", "parcels", "payments", "entities", "insights_daily" */
    scope: text("scope").notNull(),
    trigger: text("trigger").notNull().default("cron"),
    status: text("status").notNull().default("running"), // running | succeeded | partial | failed
    rangeFrom: ts("range_from"),
    rangeTo: ts("range_to"),
    apiCalls: integer("api_calls").notNull().default(0),
    itemsRead: integer("items_read").notNull().default(0),
    itemsWritten: integer("items_written").notNull().default(0),
    errorCount: integer("error_count").notNull().default(0),
    summary: jsonb("summary").$type<Record<string, unknown>>().notNull().default({}),
    startedBy: uuid("started_by").references(() => users.id, { onDelete: "set null" }),
    startedAt: createdAt(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("sync_runs_provider_scope_idx").on(t.provider, t.scope, t.startedAt)],
);

export const syncErrors = pgTable(
  "sync_errors",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    syncRunId: uuid("sync_run_id")
      .notNull()
      .references(() => syncRuns.id, { onDelete: "cascade" }),
    /** auth | permission | rate_limit | validation | network | upstream | unknown */
    category: text("category").notNull(),
    message: text("message").notNull(),
    /** Upstream request / trace id (e.g. Meta fbtrace_id) — never a credential. */
    upstreamRef: text("upstream_ref"),
    context: jsonb("context").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("sync_errors_run_idx").on(t.syncRunId)],
);

/** Non-overlapping scheduled jobs: a run holds the lease until it finishes or the lease expires. */
export const jobLeases = pgTable("job_leases", {
  name: text("name").primaryKey(),
  holder: text("holder").notNull(),
  expiresAt: ts("expires_at").notNull(),
  acquiredAt: ts("acquired_at").notNull().defaultNow(),
});

export const jobRuns = pgTable(
  "job_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    trigger: text("trigger").notNull(), // cron | manual
    status: text("status").notNull(), // running | succeeded | failed | skipped
    result: jsonb("result").$type<Record<string, unknown>>().notNull().default({}),
    error: text("error"),
    startedAt: createdAt(),
    finishedAt: ts("finished_at"),
  },
  (t) => [index("job_runs_name_idx").on(t.name, t.startedAt)],
);
