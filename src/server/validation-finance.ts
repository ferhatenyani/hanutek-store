import { z } from "zod";
import {
  CHARGE_SETTLEMENT_VALUES,
  COST_TYPE_VALUES,
  COURIER_CHARGE_TYPES,
  EVIDENCE_TYPE_VALUES,
  EXPENSE_ALLOCATION_VALUES,
  ISSUE_REASON_VALUES,
  ORDER_STATUS_VALUES,
  TRANSFER_KIND_VALUES,
  TRANSFER_METHOD_VALUES,
  VERIFICATION_STATUS_VALUES,
} from "@/lib/domain";

/*
 * Request schemas for the integration / courier / finance admin APIs.
 * Field error codes map to French in src/admin/lib/client.ts (FIELD_ERROR).
 */

const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => z.string().trim().min(1, "required").max(max);
const uuid = z.string().uuid("invalid_id");
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date").refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)), "invalid_date");
/** Integer DZD amount (whole dinars). */
const dzd = z.number().int("invalid_amount").min(0, "invalid_amount").max(100_000_000, "invalid_amount");
const dzdPos = z.number().int("invalid_amount").min(1, "invalid_amount").max(100_000_000, "invalid_amount");
const nullableDzd = dzd.nullable();
const currency = z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "invalid_currency");
const rate = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim().replace(",", "."))
  .refine((v) => /^\d{1,12}(\.\d{1,6})?$/.test(v) && Number(v) > 0, "invalid_rate");
const evidence = {
  verificationStatus: z.enum(VERIFICATION_STATUS_VALUES).default("pending_verification"),
  evidenceType: z.enum(EVIDENCE_TYPE_VALUES).nullable().optional(),
  evidenceRef: text(200).nullable().optional(),
};
const dateTime = z.coerce.date({ message: "invalid_date" });

// ------------------------------------------------------------ integrations

export const zrCredentialsSchema = z.object({
  tenantId: uuid,
  apiKey: z.string().trim().min(16, "too_short").max(500, "too_long"),
  baseUrl: z.string().trim().url("invalid_url").optional(),
});
export const integrationSettingsSchema = z.object({ enabled: z.boolean().optional(), config: z.record(z.string(), z.unknown()).optional() });

export const mappingRuleSchema = z.object({
  kind: z.enum(["state", "situation"]),
  stateName: text(120).nullable().default(null),
  situationSlug: text(120).nullable().default(null),
  isReturn: z.boolean().nullable().default(null),
  parcelType: text(60).nullable().default(null),
  internalStatus: z.enum(ORDER_STATUS_VALUES).nullable().default(null),
  issueReason: z.enum(ISSUE_REASON_VALUES).nullable().default(null),
  failedAttemptFrom: text(120).nullable().default(null),
  fromTemplate: z.boolean().default(false),
  enabled: z.boolean().default(true),
});
export const mappingReplaceSchema = z.object({ rules: z.array(mappingRuleSchema).max(500), note: required(300) });

// ------------------------------------------------------------ ad accounts & FX (per ad account)

export const adAccountCreateSchema = z.object({
  metaAccountId: z.string().trim().regex(/^act_\d{5,20}$/, "invalid_account"),
  name: required(120),
});
export const accountCurrencySchema = z.object({ currency, effectiveFrom: isoDay, note: text(300).nullable().optional() });
export const fxRateSchema = z.object({ currency, rateDzd: rate, effectiveFrom: isoDay, note: text(300).nullable().optional() });
export const fxCorrectSchema = z.object({ rateDzd: rate, effectiveFrom: isoDay.optional(), note: required(300) });

// ------------------------------------------------------------ costs

export const productCostSchema = z.object({
  productId: uuid,
  variantId: uuid.nullable().optional(),
  unitCost: nullableDzd,
  packagingCost: nullableDzd,
  handlingCost: nullableDzd,
  validFrom: dateTime,
  note: text(300).nullable().optional(),
});
export const costOverrideSchema = z.object({ costType: z.enum(COST_TYPE_VALUES), amount: dzd, reason: required(300) });

// ------------------------------------------------------------ courier money

export const feeEntrySchema = z.object({
  feeType: z.enum(COURIER_CHARGE_TYPES),
  wilaya: text(3).nullable().optional(),
  deliveryType: z.enum(["home", "pickup-point"]).nullable().optional(),
  amount: nullableDzd.optional(),
  rateBp: z.number().int().min(0).max(10_000).nullable().optional(),
  validFrom: dateTime,
  note: text(300).nullable().optional(),
  ...evidence,
});

export const chargeSchema = z.object({
  orderNumber: text(20).nullable().optional(),
  chargeType: z.enum(COURIER_CHARGE_TYPES),
  amount: dzd,
  settlement: z.enum(CHARGE_SETTLEMENT_VALUES),
  transferId: uuid.nullable().optional(),
  chargeDate: isoDay.nullable().optional(),
  note: text(300).nullable().optional(),
  ...evidence,
});
export const voidSchema = z.object({ reason: required(300) });

export const transferSchema = z.object({
  transferDate: isoDay,
  receivedAt: dateTime.nullable().optional(),
  amount: dzdPos,
  method: z.enum(TRANSFER_METHOD_VALUES).default("cash"),
  kind: z.enum(TRANSFER_KIND_VALUES).default("unknown"),
  externalRef: text(120).nullable().optional(),
  note: text(300).nullable().optional(),
  lines: z.array(z.object({ trackingNumber: text(60).nullable(), raw: z.record(z.string(), z.unknown()).default({}) })).max(2000).optional(),
  ...evidence,
});
export const allocationSchema = z.object({ orderNumber: required(20), amount: dzdPos, note: text(300).nullable().optional() });
export const noteSchema = z.object({ note: required(300) });

export const settlementImportSchema = z.object({
  fileName: required(200),
  /** CSV text (the real ZR export format is not known yet: stored raw). */
  content: z.string().min(1, "required").max(4_000_000, "too_long"),
});

export const fieldInterpretationSchema = z.object({
  fieldPath: required(120),
  chargeType: z.enum(COURIER_CHARGE_TYPES).nullable().optional(),
  meaning: required(500),
  evidenceType: z.enum(EVIDENCE_TYPE_VALUES),
  evidenceRef: required(200),
});

export const expenseSchema = z.object({
  expenseDate: isoDay,
  category: required(80),
  amount: dzdPos,
  note: text(300).nullable().optional(),
  allocation: z.enum(EXPENSE_ALLOCATION_VALUES).default("none"),
  productId: uuid.nullable().optional(),
  metaCampaignId: text(40).nullable().optional(),
});
