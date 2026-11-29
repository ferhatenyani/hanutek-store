import "server-only";
import { and, desc, eq, inArray, lte } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { orderItems, orders, productVariants } from "../db/schema";
import { orderCostOverrides, orderCostSnapshots, productCosts } from "../db/schema-finance";
import { AppError } from "../lib/errors";
import { audit, type AuditActor } from "../services/audit";
import type { CostType } from "@/lib/domain";

/*
 * Product costs are effective-dated and append-only. An order's costs are
 * FROZEN when it is confirmed (order_cost_snapshots) so later price changes
 * never rewrite history. A null cost means "unknown" (shown as "Manquant"),
 * never zero.
 */

export type CostRow = typeof productCosts.$inferSelect;

/**
 * Picks the cost row applying to (product, variant) at `at`: the latest
 * variant-specific row valid at that time, else the latest product-level row.
 */
export function resolveProductCost(rows: CostRow[], productId: string, variantId: string | null, at: Date): CostRow | null {
  const valid = rows.filter((r) => r.productId === productId && r.validFrom.getTime() <= at.getTime());
  const latest = (xs: CostRow[]) =>
    xs.sort((a, b) => b.validFrom.getTime() - a.validFrom.getTime() || b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null;
  return (variantId ? latest(valid.filter((r) => r.variantId === variantId)) : null) ?? latest(valid.filter((r) => r.variantId === null));
}

export interface ProductCostInput {
  productId: string;
  variantId?: string | null;
  unitCost: number | null;
  packagingCost: number | null;
  handlingCost: number | null;
  validFrom: Date;
  note?: string | null;
}

export async function addProductCost(d: DbOrTx, input: ProductCostInput, actor: AuditActor) {
  if (input.variantId) {
    const [v] = await d.select({ productId: productVariants.productId }).from(productVariants).where(eq(productVariants.id, input.variantId));
    if (!v || v.productId !== input.productId) throw new AppError("VALIDATION", "Variant does not belong to product", { fields: { variantId: "invalid_id" } });
  }
  const [row] = await d
    .insert(productCosts)
    .values({ ...input, variantId: input.variantId ?? null, note: input.note ?? null, createdBy: actor.id })
    .returning();
  await audit(d, actor, "product_cost.create", { type: "product", id: input.productId }, { after: row });
  return row;
}

/**
 * Freezes the cost of every line of an order (idempotent: lines already
 * snapshotted are left untouched). Called when the order is confirmed.
 */
export async function snapshotOrderCosts(d: DbOrTx, orderId: string, trigger: "confirmed" | "backfill", at = new Date()) {
  const items = await d.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  if (items.length === 0) return 0;
  const done = await d
    .select({ itemId: orderCostSnapshots.orderItemId })
    .from(orderCostSnapshots)
    .where(eq(orderCostSnapshots.orderId, orderId));
  const pending = items.filter((i) => !done.some((x) => x.itemId === i.id));
  if (pending.length === 0) return 0;
  const productIds = [...new Set(pending.map((i) => i.productId).filter((x): x is string => Boolean(x)))];
  const rows = productIds.length
    ? await d.select().from(productCosts).where(and(inArray(productCosts.productId, productIds), lte(productCosts.validFrom, at)))
    : [];
  await d
    .insert(orderCostSnapshots)
    .values(
      pending.map((i) => {
        const c = i.productId ? resolveProductCost(rows, i.productId, i.variantId, at) : null;
        return {
          orderId,
          orderItemId: i.id,
          productId: i.productId,
          variantId: i.variantId,
          qty: i.qty,
          unitCost: c?.unitCost ?? null,
          packagingCost: c?.packagingCost ?? null,
          handlingCost: c?.handlingCost ?? null,
          productCostId: c?.id ?? null,
          trigger,
          capturedAt: at,
        };
      }),
    )
    .onConflictDoNothing();
  return pending.length;
}

export async function addCostOverride(d: DbOrTx, orderNumber: string, input: { costType: CostType; amount: number; reason: string }, actor: AuditActor) {
  const [o] = await d.select({ id: orders.id }).from(orders).where(eq(orders.number, orderNumber.toUpperCase()));
  if (!o) throw new AppError("NOT_FOUND", "Order not found");
  const [row] = await d.insert(orderCostOverrides).values({ orderId: o.id, ...input, createdBy: actor.id }).returning();
  await audit(d, actor, "order_cost.override", { type: "order", id: orderNumber.toUpperCase() }, { after: input });
  return row;
}

/** Latest override per cost type (append-only table: newest row wins). */
export async function currentOverrides(d: DbOrTx, orderId: string) {
  const rows = await d.select().from(orderCostOverrides).where(eq(orderCostOverrides.orderId, orderId)).orderBy(desc(orderCostOverrides.createdAt));
  const out = new Map<CostType, (typeof rows)[number]>();
  for (const r of rows) if (!out.has(r.costType)) out.set(r.costType, r);
  return out;
}
