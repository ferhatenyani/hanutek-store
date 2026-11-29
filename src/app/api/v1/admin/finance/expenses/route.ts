import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { expenses } from "@/server/db/schema-finance";
import { expenseSchema } from "@/server/validation-finance";
import { addExpense } from "@/server/finance/courier-ledger";

export const GET = route({ auth: { permission: "finance:read" } }, async () => {
  const db = await getDb();
  return { items: await db.select().from(expenses).orderBy(desc(expenses.expenseDate), desc(expenses.createdAt)).limit(500) };
});

export const POST = route({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(expenseSchema);
  return Response.json({ expense: await inTx((tx) => addExpense(tx, body, actorOf(ctx))) }, { status: 201 });
});
