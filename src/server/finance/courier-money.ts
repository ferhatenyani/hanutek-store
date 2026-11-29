import type { CourierChargeType, VerificationStatus } from "@/lib/domain";

/*
 * PURE per-order courier money breakdown (owner's courier model, §0.0-4):
 *
 *  delivered:  customer pays product + shipping to the courier; the courier
 *              KEEPS the customer shipping fee and transfers the product amount.
 *  RTO:        we pay the courier the return fee.
 *
 *  - customer shipping fee: pass-through retained by the courier → neither revenue nor cost
 *  - product amount: revenue, recognised once, at delivery
 *  - transfers: cash reconciliation, never revenue
 *  - courier charges: ACTUAL values from evidence only; an expected value may
 *    come from the admin's fee schedule and is labelled (unverified if so);
 *    otherwise "missing" — never 0, never hard-coded.
 */

export type Basis = "actual" | "expected" | "expected_unverified" | "missing";

export interface ChargeIn {
  id: string;
  chargeType: CourierChargeType;
  amount: number;
  settlement: "deducted_from_transfer" | "invoiced" | "paid_directly";
  verificationStatus: VerificationStatus;
  voidedAt: Date | null;
}

export interface FeeEntryIn {
  id: string;
  feeType: CourierChargeType;
  wilaya: string | null;
  deliveryType: string | null;
  amount: number | null;
  rateBp: number | null;
  validFrom: Date;
  verificationStatus: VerificationStatus;
}

export interface OrderMoneyIn {
  status: string;
  subtotal: number;
  discount: number;
  shippingFee: number;
  wilaya: string;
  deliveryType?: string | null;
  deliveredAt: Date | null;
  returnedAt: Date | null;
  placedAt: Date;
}

export interface Figure {
  amount: number | null;
  basis: Basis;
  sourceId?: string | null;
}

export interface CourierMoney {
  productAmount: number;
  /** Pass-through: not revenue, not cost. */
  customerShippingFee: number;
  courierCollectedExpected: number;
  courierRetainedShipping: number;
  /** Actual charges deducted from transfers (cost). */
  deductions: { chargeId: string; chargeType: CourierChargeType; amount: number; verified: boolean }[];
  /** Actual charges invoiced / paid directly (cost). */
  otherCharges: { chargeId: string; chargeType: CourierChargeType; amount: number; verified: boolean }[];
  rtoFee: Figure;
  expectedTransfer: number | null;
  allocated: number;
  /** Revenue recognised for this order (0 unless delivered). */
  revenue: number;
  /** Sum of known courier costs for this order (actual, plus the RTO figure when one is known). */
  courierCosts: number;
  complete: boolean;
  missing: string[];
}

const isReturnStatus = (s: string) => s === "return_in_progress" || s === "returned";

/** Latest applicable schedule entry (most specific scope first). */
export function expectedFee(entries: FeeEntryIn[], feeType: CourierChargeType, wilaya: string, deliveryType: string | null, at: Date): FeeEntryIn | null {
  const candidates = entries.filter(
    (e) =>
      e.feeType === feeType &&
      e.validFrom.getTime() <= at.getTime() &&
      (e.wilaya === null || e.wilaya === wilaya) &&
      (e.deliveryType === null || e.deliveryType === deliveryType),
  );
  const specificity = (e: FeeEntryIn) => (e.wilaya ? 2 : 0) + (e.deliveryType ? 1 : 0);
  return candidates.sort((a, b) => specificity(b) - specificity(a) || b.validFrom.getTime() - a.validFrom.getTime())[0] ?? null;
}

export function computeCourierMoney(o: OrderMoneyIn, charges: ChargeIn[], fees: FeeEntryIn[], allocated: number): CourierMoney {
  const live = charges.filter((c) => !c.voidedAt);
  const productAmount = Math.max(0, o.subtotal - o.discount);
  const delivered = o.status === "delivered";
  const rto = isReturnStatus(o.status);
  const missing: string[] = [];

  const asLine = (c: ChargeIn) => ({ chargeId: c.id, chargeType: c.chargeType, amount: c.amount, verified: c.verificationStatus === "verified" });
  const deductions = live.filter((c) => c.settlement === "deducted_from_transfer").map(asLine);
  const otherCharges = live.filter((c) => c.settlement !== "deducted_from_transfer").map(asLine);

  let rtoFee: Figure = { amount: null, basis: "missing" };
  if (rto) {
    const actual = live.find((c) => c.chargeType === "return_rto");
    if (actual) rtoFee = { amount: actual.amount, basis: "actual", sourceId: actual.id };
    else {
      const e = expectedFee(fees, "return_rto", o.wilaya, o.deliveryType ?? null, o.returnedAt ?? o.placedAt);
      if (e?.amount !== null && e?.amount !== undefined) rtoFee = { amount: e.amount, basis: e.verificationStatus === "verified" ? "expected" : "expected_unverified", sourceId: e.id };
      else missing.push("Frais de retour (RTO) inconnus");
    }
  }

  const deducted = deductions.reduce((s, d) => s + d.amount, 0);
  const actualCosts = live.filter((c) => !(rto && c.chargeType === "return_rto")).reduce((s, c) => s + c.amount, 0);
  const courierCosts = actualCosts + (rto ? (rtoFee.amount ?? 0) : 0);
  const expectedTransfer = delivered ? productAmount - deducted : null;

  return {
    productAmount,
    customerShippingFee: o.shippingFee,
    courierCollectedExpected: delivered ? productAmount + o.shippingFee : 0,
    courierRetainedShipping: delivered ? o.shippingFee : 0,
    deductions,
    otherCharges,
    rtoFee,
    expectedTransfer,
    allocated,
    revenue: delivered ? productAmount : 0,
    courierCosts,
    complete: missing.length === 0,
    missing,
  };
}
