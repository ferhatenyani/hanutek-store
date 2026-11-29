import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { courierFeeSchedule } from "@/server/db/schema-finance";
import { feeEntrySchema } from "@/server/validation-finance";
import { addFeeEntry } from "@/server/finance/courier-ledger";

/** Expected courier fees entered by an admin (empty by default; nothing is assumed). */
export const GET = route({ auth: { permission: "finance:read" } }, async () => {
  const db = await getDb();
  return { items: await db.select().from(courierFeeSchedule).orderBy(desc(courierFeeSchedule.validFrom)) };
});

export const POST = route({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(feeEntrySchema);
  return Response.json({ fee: await inTx((tx) => addFeeEntry(tx, { provider: "zr_express", ...body }, actorOf(ctx))) }, { status: 201 });
});
