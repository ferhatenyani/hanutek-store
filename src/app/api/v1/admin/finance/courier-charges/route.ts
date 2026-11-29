import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { courierCharges } from "@/server/db/schema-finance";
import { chargeSchema } from "@/server/validation-finance";
import { recordCharge } from "@/server/finance/courier-ledger";

export const GET = route({ auth: { permission: "finance:read" } }, async () => {
  const db = await getDb();
  return { items: await db.select().from(courierCharges).orderBy(desc(courierCharges.createdAt)).limit(500) };
});

/** An ACTUAL courier fee / deduction, with its evidence. One live charge per order and type. */
export const POST = route({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(chargeSchema);
  return Response.json({ charge: await inTx((tx) => recordCharge(tx, { provider: "zr_express", ...body }, actorOf(ctx))) }, { status: 201 });
});
