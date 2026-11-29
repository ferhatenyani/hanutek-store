import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { COURIER_EVENT_SOURCES, COURIER_PROVIDERS, MAPPING_RESULT_VALUES } from "../../lib/domain";
import { createdAt, issueReasonEnum, orderStatusEnum, orders, ts, users } from "./schema";

/*
 * Courier (ZR Express) state data. The courier's own values are preserved RAW
 * and are never coerced: the catalogue is loaded only from the provider's API
 * for OUR tenant, and mappings may reference only values present in it.
 */

export const courierProviderEnum = pgEnum("courier_provider", COURIER_PROVIDERS);
export const courierEventSourceEnum = pgEnum("courier_event_source", COURIER_EVENT_SOURCES);
export const mappingResultEnum = pgEnum("courier_mapping_result", MAPPING_RESULT_VALUES);

/** One fetched workflow definition. A new version is stored only when its content hash changes. */
export const courierCatalogVersions = pgTable(
  "courier_catalog_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    /** Tenant the catalogue belongs to (ZR X-Tenant id; not a secret). */
    tenantRef: text("tenant_ref").notNull(),
    version: integer("version").notNull(),
    workflowId: text("workflow_id").notNull(),
    workflowName: text("workflow_name"),
    sha256: text("sha256").notNull(),
    raw: jsonb("raw").notNull(),
    fetchedAt: ts("fetched_at").notNull().defaultNow(),
    fetchedBy: uuid("fetched_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("courier_catalog_version_uq").on(t.provider, t.tenantRef, t.version),
    uniqueIndex("courier_catalog_hash_uq").on(t.provider, t.tenantRef, t.sha256),
  ],
);

export const courierStates = pgTable(
  "courier_states",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    catalogVersionId: uuid("catalog_version_id")
      .notNull()
      .references(() => courierCatalogVersions.id, { onDelete: "cascade" }),
    /** Courier's state id (uuid) and name/label, exactly as received. */
    stateId: text("state_id").notNull(),
    name: text("name").notNull(),
    label: text("label"),
    ranking: integer("ranking"),
    requirements: jsonb("requirements").$type<string[]>().notNull().default([]),
    transitions: jsonb("transitions").$type<{ to: string; action: string | null }[]>().notNull().default([]),
    /** Admin display override (e.g. adds a missing accent). The raw label is never altered. */
    displayLabel: text("display_label"),
  },
  (t) => [uniqueIndex("courier_states_name_uq").on(t.catalogVersionId, t.name)],
);

export const courierSituations = pgTable(
  "courier_situations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    catalogVersionId: uuid("catalog_version_id")
      .notNull()
      .references(() => courierCatalogVersions.id, { onDelete: "cascade" }),
    stateName: text("state_name").notNull(),
    slug: text("slug").notNull(),
    label: text("label"),
    metadataType: text("metadata_type"),
  },
  (t) => [uniqueIndex("courier_situations_uq").on(t.catalogVersionId, t.stateName, t.slug)],
);

/** A set of mapping rules bound to one catalogue version. The latest activated version is in force. */
export const courierMappingVersions = pgTable(
  "courier_mapping_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    catalogVersionId: uuid("catalog_version_id")
      .notNull()
      .references(() => courierCatalogVersions.id, { onDelete: "restrict" }),
    version: integer("version").notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("courier_mapping_version_uq").on(t.provider, t.version)],
);

/**
 * kind = "state": (state_name, is_return?, parcel_type?) → internal status.
 * kind = "situation": (situation_slug, state_name?) → issue reason.
 * NULL match columns mean "any". Only values present in the bound catalogue are accepted (service-enforced).
 */
export const courierStatusMappings = pgTable(
  "courier_status_mappings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mappingVersionId: uuid("mapping_version_id")
      .notNull()
      .references(() => courierMappingVersions.id, { onDelete: "cascade" }),
    kind: text("kind").$type<"state" | "situation">().notNull(),
    stateName: text("state_name"),
    situationSlug: text("situation_slug"),
    isReturn: boolean("is_return"),
    parcelType: text("parcel_type"),
    internalStatus: orderStatusEnum("internal_status"),
    issueReason: issueReasonEnum("issue_reason"),
    /** Counts the event as a failed delivery attempt when reached from this previous state. */
    failedAttemptFrom: text("failed_attempt_from"),
    /** Came from the approved template v1 (vs added by an admin). */
    fromTemplate: boolean("from_template").notNull().default(false),
    enabled: boolean("enabled").notNull().default(true),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("courier_mappings_version_idx").on(t.mappingVersionId, t.kind)],
);

/** Append-only history of what the courier reported, RAW, plus what the mapping did with it. */
export const courierEvents = pgTable(
  "courier_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    source: courierEventSourceEnum("source").notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    externalParcelId: text("external_parcel_id"),
    trackingNumber: text("tracking_number"),
    /** Courier's history entry id when available — makes polling idempotent. */
    externalEventId: text("external_event_id"),
    stateId: text("state_id"),
    stateName: text("state_name"),
    stateLabel: text("state_label"),
    previousStateName: text("previous_state_name"),
    situationSlug: text("situation_slug"),
    situationLabel: text("situation_label"),
    isReturn: boolean("is_return"),
    parcelType: text("parcel_type"),
    occurredAt: ts("occurred_at").notNull(),
    receivedAt: ts("received_at").notNull().defaultNow(),
    raw: jsonb("raw").notNull(),
    catalogVersionId: uuid("catalog_version_id").references(() => courierCatalogVersions.id, { onDelete: "set null" }),
    mappingVersionId: uuid("mapping_version_id").references(() => courierMappingVersions.id, { onDelete: "set null" }),
    mappedStatus: orderStatusEnum("mapped_status"),
    mappedReason: issueReasonEnum("mapped_reason"),
    mappingResult: mappingResultEnum("mapping_result").notNull(),
    mappingDetail: text("mapping_detail"),
    /** Set when an admin has looked at an unmapped / blocked event. */
    reviewedAt: ts("reviewed_at"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    uniqueIndex("courier_events_external_uq").on(t.provider, t.externalEventId).where(sql`${t.externalEventId} is not null`),
    // coalesce(): an event without a situation is still deduplicated (NULLs are distinct in unique indexes)
    uniqueIndex("courier_events_natural_uq")
      .on(t.provider, t.externalParcelId, t.stateName, sql`coalesce(${t.situationSlug}, '')`, t.occurredAt)
      .where(sql`${t.externalEventId} is null`),
    index("courier_events_order_idx").on(t.orderId, t.occurredAt),
    index("courier_events_review_idx").on(t.mappingResult, t.reviewedAt),
  ],
);
