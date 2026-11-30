import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import { productCosts } from "@/server/db/schema-finance";
import { productCostSchema } from "@/server/validation-finance";
import { addProductCost } from "@/server/finance/costs";

export const GET = route({ auth: { permission: "finance:read" } }, async (ctx) => {
  const { productId } = ctx.query(z.object({ productId: z.string().uuid("invalid_id") }));
  const db = await getDb();
  return { items: await db.select().from(productCosts).where(eq(productCosts.productId, productId)).orderBy(desc(productCosts.validFrom), desc(productCosts.createdAt)) };
});

/** New effective-dated cost row (history is never edited). null = unknown, not zero. */
export const POST = route({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(productCostSchema);
  return Response.json({ cost: await inTx((tx) => addProductCost(tx, body, actorOf(ctx))) }, { status: 201 });
});
