import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgEnum, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  CHARGE_SETTLEMENT_VALUES,
  COST_TYPE_VALUES,
  COURIER_CHARGE_TYPES,
  DATA_SOURCE_VALUES,
  EVIDENCE_TYPE_VALUES,
  EXPENSE_ALLOCATION_VALUES,
  TRANSFER_KIND_VALUES,
  TRANSFER_METHOD_VALUES,
  VERIFICATION_STATUS_VALUES,
} from "../../lib/domain";
import { createdAt, orderItems, orders, productVariants, products, ts, users } from "./schema";
import { courierProviderEnum } from "./schema-courier";

/*
 * Financial records. Money = integer DZD. Rules (META_INTEGRATION_PROGRESS.md §E):
 *  - history is append-only (effective-dated rows, voids/reversals instead of edits);
 *  - no courier fee or deduction is ever hard-coded: values come from entries backed by evidence;
 *  - the customer shipping fee retained by the courier is neither revenue nor cost;
 *  - transfers reconcile cash; they are never revenue.
 */

export const verificationStatusEnum = pgEnum("verification_status", VERIFICATION_STATUS_VALUES);
export const evidenceTypeEnum = pgEnum("evidence_type", EVIDENCE_TYPE_VALUES);
export const courierChargeTypeEnum = pgEnum("courier_charge_type", COURIER_CHARGE_TYPES);
export const chargeSettlementEnum = pgEnum("charge_settlement", CHARGE_SETTLEMENT_VALUES);
export const transferKindEnum = pgEnum("transfer_kind", TRANSFER_KIND_VALUES);
export const transferMethodEnum = pgEnum("transfer_method", TRANSFER_METHOD_VALUES);
export const dataSourceEnum = pgEnum("data_source", DATA_SOURCE_VALUES);
export const costTypeEnum = pgEnum("cost_type", COST_TYPE_VALUES);
export const expenseAllocationEnum = pgEnum("expense_allocation", EXPENSE_ALLOCATION_VALUES);

const money = (name: string) => integer(name);
const evidence = {
  verificationStatus: verificationStatusEnum("verification_status").notNull().default("pending_verification"),
  evidenceType: evidenceTypeEnum("evidence_type"),
  /** Document reference (statement number, invoice number, file name). */
  evidenceRef: text("evidence_ref"),
};

// ---------------------------------------------------------------- product costs

/**
 * Effective-dated unit costs per variant (variant_id set) or per product
 * (variant_id null = default for every variant). NULL = unknown (not zero).
 */
export const productCosts = pgTable(
  "product_costs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    productId: uuid("product_id")
      .notNull()
      .references(() => products.id, { onDelete: "cascade" }),
    variantId: uuid("variant_id").references(() => productVariants.id, { onDelete: "cascade" }),
    unitCost: money("unit_cost"),
    packagingCost: money("packaging_cost"),
    handlingCost: money("handling_cost"),
    validFrom: ts("valid_from").notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("product_costs_lookup_idx").on(t.productId, t.variantId, t.validFrom),
    check("product_costs_nonneg", sql`coalesce(${t.unitCost}, 0) >= 0 and coalesce(${t.packagingCost}, 0) >= 0 and coalesce(${t.handlingCost}, 0) >= 0`),
  ],
);

/** Immutable per-line cost snapshot, frozen when the order is confirmed. */
export const orderCostSnapshots = pgTable(
  "order_cost_snapshots",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    orderItemId: uuid("order_item_id")
      .notNull()
      .references(() => orderItems.id, { onDelete: "cascade" }),
    productId: uuid("product_id"),
    variantId: uuid("variant_id"),
    qty: integer("qty").notNull(),
    unitCost: money("unit_cost"),
    packagingCost: money("packaging_cost"),
    handlingCost: money("handling_cost"),
    /** product_costs row(s) used; null when no cost was known (→ "Manquant"). */
    productCostId: uuid("product_cost_id"),
    trigger: text("trigger").notNull(), // confirmed | backfill
    capturedAt: ts("captured_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("order_cost_snapshots_item_uq").on(t.orderItemId), index("order_cost_snapshots_order_idx").on(t.orderId)],
);

/** Audited order-level corrections; append-only, the latest row per (order, cost_type) wins. */
export const orderCostOverrides = pgTable(
  "order_cost_overrides",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    costType: costTypeEnum("cost_type").notNull(),
    amount: money("amount").notNull(),
    reason: text("reason").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("order_cost_overrides_idx").on(t.orderId, t.costType, t.createdAt), check("order_cost_overrides_nonneg", sql`${t.amount} >= 0`)],
);

// ---------------------------------------------------------------- courier fees & charges

/**
 * Optional fee schedule entered by an admin, used ONLY to compute expected
 * amounts. Empty by default — nothing is seeded (advertised prices are not proof).
 */
export const courierFeeSchedule = pgTable(
  "courier_fee_schedule",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    feeType: courierChargeTypeEnum("fee_type").notNull(),
    /** Wilaya code or null (any). */
    wilaya: text("wilaya"),
    /** "home" | "pickup-point" | null (any) */
    deliveryType: text("delivery_type"),
    amount: money("amount"),
    /** Percentage of the collected amount in basis points (1 % = 100), for commission-type fees. */
    rateBp: integer("rate_bp"),
    validFrom: ts("valid_from").notNull(),
    note: text("note"),
    ...evidence,
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("courier_fee_lookup_idx").on(t.provider, t.feeType, t.validFrom),
    check("courier_fee_value", sql`(${t.amount} is not null and ${t.amount} >= 0) or (${t.rateBp} is not null and ${t.rateBp} between 0 and 10000)`),
  ],
);

/**
 * ACTUAL courier charges (fees / deductions) with their evidence. Double-count
 * guard: at most one live (non-voided) charge per (order, charge type). A
 * charge seen both on a transfer and on an invoice is ONE row.
 */
export const courierCharges = pgTable(
  "courier_charges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    /** Null for charges not tied to one order (e.g. storage for a period). */
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    chargeType: courierChargeTypeEnum("charge_type").notNull(),
    amount: money("amount").notNull(),
    settlement: chargeSettlementEnum("settlement").notNull(),
    transferId: uuid("transfer_id").references(() => courierTransfers.id, { onDelete: "restrict" }),
    chargeDate: date("charge_date", { mode: "string" }),
    note: text("note"),
    ...evidence,
    source: dataSourceEnum("source").notNull().default("manual"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    voidedAt: ts("voided_at"),
    voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
    voidReason: text("void_reason"),
  },
  (t) => [
    uniqueIndex("courier_charges_live_uq").on(t.orderId, t.chargeType).where(sql`${t.voidedAt} is null and ${t.orderId} is not null`),
    index("courier_charges_transfer_idx").on(t.transferId),
    check("courier_charges_nonneg", sql`${t.amount} >= 0`),
  ],
);

// ---------------------------------------------------------------- transfers & reconciliation

/** Cash actually received from the courier (daily payout, advance withdrawal, scheduled collection…). */
export const courierTransfers = pgTable(
  "courier_transfers",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    transferDate: date("transfer_date", { mode: "string" }).notNull(),
    receivedAt: ts("received_at"),
    amount: money("amount").notNull(),
    method: transferMethodEnum("method").notNull().default("cash"),
    kind: transferKindEnum("kind").notNull().default("unknown"),
    /** Courier's reference (e.g. ZR supplier-payment referenceId) and status, RAW. */
    externalRef: text("external_ref"),
    externalId: text("external_id"),
    externalStatusRaw: text("external_status_raw"),
    source: dataSourceEnum("source").notNull(),
    importId: uuid("import_id"),
    raw: jsonb("raw"),
    note: text("note"),
    ...evidence,
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("courier_transfers_external_uq").on(t.provider, t.externalId).where(sql`${t.externalId} is not null`),
    index("courier_transfers_date_idx").on(t.transferDate),
    check("courier_transfers_pos", sql`${t.amount} > 0`),
  ],
);

/** Optional per-parcel detail of a transfer (statement / import / API), stored RAW before interpretation. */
export const courierTransferLines = pgTable(
  "courier_transfer_lines",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => courierTransfers.id, { onDelete: "cascade" }),
    trackingNumber: text("tracking_number"),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    matchStatus: text("match_status").notNull().default("unmatched"), // matched | unmatched | ambiguous
    raw: jsonb("raw").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("courier_transfer_lines_transfer_idx").on(t.transferId), index("courier_transfer_lines_order_idx").on(t.orderId)],
);

/**
 * Money of a transfer assigned to an order. Append-only: a correction is a
 * negative row reversing an earlier one (reverses_id, at most once).
 */
export const transferAllocations = pgTable(
  "transfer_allocations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    transferId: uuid("transfer_id")
      .notNull()
      .references(() => courierTransfers.id, { onDelete: "restrict" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    amount: money("amount").notNull(),
    allocatedBy: text("allocated_by").notNull(), // manual | line_match
    reversesId: uuid("reverses_id"),
    note: text("note"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [
    index("transfer_allocations_transfer_idx").on(t.transferId),
    index("transfer_allocations_order_idx").on(t.orderId),
    uniqueIndex("transfer_allocations_reverses_uq").on(t.reversesId).where(sql`${t.reversesId} is not null`),
    check("transfer_allocations_sign", sql`(${t.reversesId} is null and ${t.amount} > 0) or (${t.reversesId} is not null and ${t.amount} < 0)`),
  ],
);

/** An uploaded settlement file. Rows are kept RAW; a parser (none until a real ZR sample exists) interprets them. */
export const settlementImports = pgTable(
  "settlement_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    fileName: text("file_name").notNull(),
    sha256: text("sha256").notNull(),
    parserId: text("parser_id"),
    parserVersion: integer("parser_version"),
    status: text("status").notNull(), // awaiting_parser | parsed | failed
    rowCount: integer("row_count").notNull().default(0),
    header: jsonb("header").$type<string[]>().notNull().default([]),
    rows: jsonb("rows").$type<string[][]>().notNull().default([]),
    errors: jsonb("errors").$type<{ row: number; message: string }[]>().notNull().default([]),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("settlement_imports_hash_uq").on(t.provider, t.sha256)],
);

/**
 * Meaning assigned by an admin, WITH evidence, to a courier field whose
 * semantics are undocumented (e.g. ZR supplier-payment "labelingAmount").
 * Until one exists, the field is stored raw and never booked.
 */
export const courierFieldInterpretations = pgTable(
  "courier_field_interpretations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: courierProviderEnum("provider").notNull(),
    /** e.g. "supplier_payment.labelingAmount" */
    fieldPath: text("field_path").notNull(),
    chargeType: courierChargeTypeEnum("charge_type"),
    meaning: text("meaning").notNull(),
    evidenceType: evidenceTypeEnum("evidence_type").notNull(),
    evidenceRef: text("evidence_ref").notNull(),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    retiredAt: ts("retired_at"),
  },
  (t) => [uniqueIndex("courier_field_interp_live_uq").on(t.provider, t.fieldPath).where(sql`${t.retiredAt} is null`)],
);

// ---------------------------------------------------------------- other expenses & profit runs

export const expenses = pgTable(
  "expenses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    expenseDate: date("expense_date", { mode: "string" }).notNull(),
    category: text("category").notNull(),
    amount: money("amount").notNull(),
    note: text("note"),
    allocation: expenseAllocationEnum("allocation").notNull().default("none"),
    productId: uuid("product_id").references(() => products.id, { onDelete: "set null" }),
    metaCampaignId: text("meta_campaign_id"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
    voidedAt: ts("voided_at"),
    voidedBy: uuid("voided_by").references(() => users.id, { onDelete: "set null" }),
    voidReason: text("void_reason"),
  },
  (t) => [index("expenses_date_idx").on(t.expenseDate), check("expenses_pos", sql`${t.amount} > 0`)],
);

/** An explicit "calculer le bénéfice net" request (M4): inputs frozen in a report snapshot. */
export const profitRuns = pgTable(
  "profit_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    periodFrom: date("period_from", { mode: "string" }).notNull(),
    periodTo: date("period_to", { mode: "string" }).notNull(),
    timezone: text("timezone").notNull(),
    engineVersion: text("engine_version").notNull(),
    inputsHash: text("inputs_hash").notNull(),
    snapshotId: uuid("snapshot_id"),
    result: jsonb("result").notNull(),
    /** true only when every input (FX, costs, courier charges, transfers, mappings) was present */
    complete: boolean("complete").notNull().default(false),
    requestedBy: uuid("requested_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: createdAt(),
  },
  (t) => [index("profit_runs_period_idx").on(t.periodFrom, t.periodTo)],
);
