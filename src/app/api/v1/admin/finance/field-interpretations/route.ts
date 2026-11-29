import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { courierFieldInterpretations } from "@/server/db/schema-finance";
import { fieldInterpretationSchema } from "@/server/validation-finance";
import { interpretField } from "@/server/finance/courier-ledger";

export const GET = route({ auth: { permission: "finance:read" } }, async () => {
  const db = await getDb();
  return { items: await db.select().from(courierFieldInterpretations).orderBy(desc(courierFieldInterpretations.createdAt)) };
});

/** Assigns a meaning, WITH evidence, to an undocumented courier field (e.g. supplier_payment.labelingAmount). */
export const POST = route({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(fieldInterpretationSchema);
  return Response.json({ interpretation: await inTx((tx) => interpretField(tx, { provider: "zr_express", ...body }, actorOf(ctx))) }, { status: 201 });
});
