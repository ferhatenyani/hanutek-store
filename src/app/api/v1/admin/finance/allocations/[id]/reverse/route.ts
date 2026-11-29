import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { z } from "zod";
import { noteSchema } from "@/server/validation-finance";
import { reverseAllocation } from "@/server/finance/courier-ledger";

/** Corrections are negative rows: the original allocation is never edited or deleted. */
export const POST = route<{ id: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const { note } = await ctx.body(noteSchema);
  return Response.json(await inTx((tx) => reverseAllocation(tx, z.string().uuid().parse(ctx.params.id), note, actorOf(ctx))), { status: 201 });
});
