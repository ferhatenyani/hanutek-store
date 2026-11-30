import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { z } from "zod";
import { allocationSchema } from "@/server/validation-finance";
import { allocate } from "@/server/finance/courier-ledger";

/** Assigns part of a transfer to a delivered order (never more than the unallocated remainder). */
export const POST = route<{ id: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(allocationSchema);
  return Response.json(await inTx((tx) => allocate(tx, { transferId: z.string().uuid().parse(ctx.params.id), ...body }, actorOf(ctx))), { status: 201 });
});
