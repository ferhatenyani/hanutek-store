import type { CourierChargeType, CostType, OrderStatusId, SettlementStatus, VerificationStatus } from "@/lib/domain";

/*
 * Finance engine contract. The DATASET is a frozen, JSON-serialisable copy of
 * every input (it is what a report snapshot stores); the engine is a pure
 * function of (dataset, config). Dates are ISO strings; money is integer DZD
 * except `*Acct` decimal strings in the ad account currency.
 */

export const FINANCE_ENGINE_VERSION = "finance-1.0.0";

export interface DsItem {
  id: string;
  productId: string | null;
  slug: string;
  name: string;
  qty: number;
  unitPrice: number;
  lineTotal: number;
  /** Frozen at confirmation; null = unknown ("Manquant"), never 0. */
  unitCost: number | null;
  packagingCost: number | null;
  handlingCost: number | null;
  snapshotted: boolean;
}

export interface DsCharge {
  id: string;
  chargeType: CourierChargeType;
  amount: number;
  settlement: "deducted_from_transfer" | "invoiced" | "paid_directly";
  verificationStatus: VerificationStatus;
  voided: boolean;
}

export interface DsOrder {
  id: string;
  number: string;
  status: OrderStatusId;
  placedAt: string;
  /** Calendar day of placement in the reporting timezone (YYYY-MM-DD). */
  placedDay: string;
  deliveredAt: string | null;
  returnedAt: string | null;
  subtotal: number;
  discount: number;
  /** Customer shipping fee — retained by the courier: neither revenue nor cost. */
  shippingFee: number;
  wilaya: string;
  settlementStatus: SettlementStatus;
  settlementClosed: boolean;
  /** Every status the order has been in (order_events). */
  reached: OrderStatusId[];
  attribution: { campaignId: string | null; adsetId: string | null; adId: string | null } | null;
  items: DsItem[];
  /** Latest override per cost type (order-level totals). */
  overrides: Partial<Record<CostType, number>>;
  charges: DsCharge[];
  /** Σ transfer allocations (cash received for this order). */
  allocated: number;
  /** Courier events awaiting review (unmapped / unknown / blocked). */
  courierIssues: number;
}

export interface DsFee {
  id: string;
  feeType: CourierChargeType;
  wilaya: string | null;
  deliveryType: string | null;
  amount: number | null;
  rateBp: number | null;
  validFrom: string;
  verificationStatus: VerificationStatus;
}

export interface DsSpend {
  adAccountId: string;
  /** Calendar day in the AD ACCOUNT timezone. */
  date: string;
  campaignId: string;
  adsetId: string;
  adId: string;
  spendAcct: string;
  /** Meta-ATTRIBUTED purchases / value (platform-reported). */
  purchases: number;
  purchaseValueAcct: string;
}

export interface DsAdAccount {
  id: string;
  metaAccountId: string;
  name: string;
  timezone: string | null;
  metaReportedCurrency: string | null;
  currencyHistory: { currency: string; effectiveFrom: string; createdAt: string }[];
  fxRates: { id: string; currency: string; rateDzd: string; effectiveFrom: string; supersedesId: string | null; createdAt: string }[];
}

export interface DsExpense {
  id: string;
  date: string;
  category: string;
  amount: number;
  allocation: "none" | "product" | "campaign";
  productId: string | null;
  metaCampaignId: string | null;
}

export interface FinanceDataset {
  schema: 1;
  period: { from: string; to: string; timezone: string };
  /** Instant the data was read — used for cohort maturity (never Date.now()). */
  asOf: string;
  orders: DsOrder[];
  feeSchedule: DsFee[];
  adAccounts: DsAdAccount[];
  adSpend: DsSpend[];
  expenses: DsExpense[];
  entityNames: { campaigns: Record<string, string>; adsets: Record<string, string>; ads: Record<string, string>; products: Record<string, string> };
}

export interface FinanceConfig {
  /** Orders younger than this (days since placement) may still change outcome. */
  maturityDays: number;
  /** A cohort is mature when the share of shipped-but-unresolved orders is at most this. */
  maxOpenShare: number;
  /** Only the explicit "calculer le bénéfice net" request sets this. */
  includeNetProfit: boolean;
}

export const DEFAULT_FINANCE_CONFIG: FinanceConfig = { maturityDays: 21, maxOpenShare: 0.05, includeNetProfit: false };

export type Basis = "actual" | "expected" | "expected_unverified" | "missing" | "mixed";

export interface Figure {
  amount: number;
  basis: Basis;
  /** Orders whose value for this figure is unknown (excluded from `amount`). */
  missingCount?: number;
}

export interface Issue {
  code: string;
  severity: "blocking" | "warning" | "info";
  message: string;
  count: number;
  examples: string[];
}

export interface TraceStep {
  label: string;
  formula: string;
  values: Record<string, number | string | null>;
  result: number | string | null;
}
