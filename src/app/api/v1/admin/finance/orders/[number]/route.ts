import { eq } from "drizzle-orm";
import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { orderCostSnapshots } from "@/server/db/schema-finance";
import { currentOverrides } from "@/server/finance/costs";
import { orderCourierMoney } from "@/server/finance/courier-ledger";

/** Financial view of one order: courier money breakdown, frozen costs, overrides, settlement. */
export const GET = route<{ number: string }>({ auth: { permission: "finance:read" } }, async (ctx) => {
  const db = await getDb();
  const number = ctx.params.number.slice(0, 20).toUpperCase();
  const money = await orderCourierMoney(db, number);
  const [o] = await db.select({ id: orders.id }).from(orders).where(eq(orders.number, number));
  const [snapshots, overrides] = await Promise.all([db.select().from(orderCostSnapshots).where(eq(orderCostSnapshots.orderId, o.id)), currentOverrides(db, o.id)]);
  return { ...money, costSnapshots: snapshots, costOverrides: [...overrides.values()] };
});
