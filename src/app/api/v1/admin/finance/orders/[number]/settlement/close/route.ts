import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { noteSchema } from "@/server/validation-finance";
import { closeSettlement } from "@/server/finance/courier-ledger";

/** Accept the allocations of a delivered order as final despite a difference (audited). */
export const POST = route<{ number: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const { note } = await ctx.body(noteSchema);
  return inTx((tx) => closeSettlement(tx, ctx.params.number.slice(0, 20), note, actorOf(ctx)));
});
