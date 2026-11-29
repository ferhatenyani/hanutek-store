/**
 * Internal domain identifiers — the single source of truth shared by the
 * database enums (src/server/db/schema*.ts), validation, the API types and
 * the admin's French labels (src/admin/lib/labels-fr.ts).
 *
 * These ids are technical and stable; they are NEVER shown to users as-is.
 * Display text lives in the label modules (admin: French; storefront: i18n).
 */

/** Internal fulfilment status of an order (axis 1 — see META_INTEGRATION_PROGRESS.md §D). */
export const ORDER_STATUS_VALUES = [
  "pending",
  "confirmed",
  "packed",
  "shipped",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "return_in_progress",
  "returned",
  "cancelled",
] as const;
export type OrderStatusId = (typeof ORDER_STATUS_VALUES)[number];

/** Outcome reason — set only from official courier situations through the mapping (never by hand). */
export const ISSUE_REASON_VALUES = ["unreachable", "cancelled_by_customer", "wrong_address", "unknown"] as const;
export type IssueReason = (typeof ISSUE_REASON_VALUES)[number];

/** Financial settlement state (axis 3) — derived only from transfer allocations, never from delivery. */
export const SETTLEMENT_STATUS_VALUES = ["not_applicable", "awaiting_transfer", "partially_settled", "settled", "discrepancy"] as const;
export type SettlementStatus = (typeof SETTLEMENT_STATUS_VALUES)[number];

export const COURIER_PROVIDERS = ["zr_express"] as const;
export type CourierProvider = (typeof COURIER_PROVIDERS)[number];

export const INTEGRATION_PROVIDERS = ["meta", "zr_express"] as const;
export type IntegrationProvider = (typeof INTEGRATION_PROVIDERS)[number];

/** How a courier event reached us. */
export const COURIER_EVENT_SOURCES = ["api", "webhook"] as const;

/** What applying a courier event did to the order. */
export const MAPPING_RESULT_VALUES = ["applied", "no_change", "unmapped", "blocked_transition", "stale", "unknown_value"] as const;
export type MappingResult = (typeof MAPPING_RESULT_VALUES)[number];

/** Evidence trail for any courier money figure. */
export const VERIFICATION_STATUS_VALUES = ["pending_verification", "verified"] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUS_VALUES)[number];
export const EVIDENCE_TYPE_VALUES = ["zr_contract", "zr_statement", "zr_invoice", "zr_api", "zr_csv_export", "other"] as const;
export type EvidenceType = (typeof EVIDENCE_TYPE_VALUES)[number];

/** Courier fee / deduction kinds. Values are never hard-coded: they come from entries backed by evidence. */
export const COURIER_CHARGE_TYPES = ["delivery", "return_rto", "cod_commission", "labeling", "storage", "other"] as const;
export type CourierChargeType = (typeof COURIER_CHARGE_TYPES)[number];
/** How a courier charge was paid. */
export const CHARGE_SETTLEMENT_VALUES = ["deducted_from_transfer", "invoiced", "paid_directly"] as const;

export const TRANSFER_KIND_VALUES = ["regular", "advance", "scheduled", "unknown"] as const;
export const TRANSFER_METHOD_VALUES = ["cash", "bank", "other"] as const;
export const DATA_SOURCE_VALUES = ["manual", "csv_import", "api"] as const;
export type DataSource = (typeof DATA_SOURCE_VALUES)[number];

/** Order-level cost overrides (product costs come from snapshots). */
export const COST_TYPE_VALUES = ["product", "packaging", "handling", "other"] as const;
export type CostType = (typeof COST_TYPE_VALUES)[number];

export const EXPENSE_ALLOCATION_VALUES = ["none", "product", "campaign"] as const;
