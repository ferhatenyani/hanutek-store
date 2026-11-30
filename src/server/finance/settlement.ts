import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { orders } from "../db/schema";
import { courierCharges, transferAllocations } from "../db/schema-finance";
import type { OrderStatusId, SettlementStatus } from "@/lib/domain";

/**
 * Settlement status (axis 3) is DERIVED from transfer allocations — never set
 * by a delivery status or a courier state (ZR "encaisse"/"recouvert" have no
 * financial meaning here).
 *
 *   expected transfer = product amount (subtotal − discount)
 *                     − live courier charges marked "deducted_from_transfer"
 *
 * The customer shipping fee is retained by the courier: it is not part of the
 * expected transfer, not revenue and not a cost.
 */
export interface SettlementInput {
  orderStatus: OrderStatusId;
  expectedTransfer: number;
  allocated: number;
  /** An admin accepted the allocations as final (audited). */
  closed: boolean;
}

export function deriveSettlementStatus(i: SettlementInput): SettlementStatus {
  if (i.orderStatus !== "delivered") return i.allocated !== 0 ? "discrepancy" : "not_applicable";
  if (i.closed) return "settled";
  if (i.allocated <= 0) return "awaiting_transfer";
  if (i.allocated < i.expectedTransfer) return "partially_settled";
  if (i.allocated === i.expectedTransfer) return "settled";
  return "discrepancy";
}

export const productAmount = (o: { subtotal: number; discount: number }) => Math.max(0, o.subtotal - o.discount);

export async function settlementFigures(d: DbOrTx, orderId: string) {
  const [[alloc], [ded]] = await Promise.all([
    d
      .select({ total: sql<number>`coalesce(sum(${transferAllocations.amount}), 0)::int` })
      .from(transferAllocations)
      .where(eq(transferAllocations.orderId, orderId)),
    d
      .select({ total: sql<number>`coalesce(sum(${courierCharges.amount}), 0)::int` })
      .from(courierCharges)
      .where(and(eq(courierCharges.orderId, orderId), eq(courierCharges.settlement, "deducted_from_transfer"), isNull(courierCharges.voidedAt))),
  ]);
  return { allocated: Number(alloc.total), deductedCharges: Number(ded.total) };
}

/** Recomputes and stores orders.settlement_status. Call inside the transaction that changed its inputs. */
export async function refreshSettlementStatus(d: DbOrTx, orderId: string): Promise<SettlementStatus> {
  const [o] = await d
    .select({ status: orders.status, subtotal: orders.subtotal, discount: orders.discount, closedAt: orders.settlementClosedAt, current: orders.settlementStatus })
    .from(orders)
    .where(eq(orders.id, orderId));
  if (!o) return "not_applicable";
  const f = await settlementFigures(d, orderId);
  const next = deriveSettlementStatus({
    orderStatus: o.status,
    expectedTransfer: productAmount(o) - f.deductedCharges,
    allocated: f.allocated,
    closed: Boolean(o.closedAt),
  });
  if (next !== o.current) await d.update(orders).set({ settlementStatus: next }).where(eq(orders.id, orderId));
  return next;
}
