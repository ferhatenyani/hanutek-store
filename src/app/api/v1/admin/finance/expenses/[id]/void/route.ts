import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { z } from "zod";
import { voidSchema } from "@/server/validation-finance";
import { voidExpense } from "@/server/finance/courier-ledger";

export const POST = route<{ id: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const { reason } = await ctx.body(voidSchema);
  return { expense: await inTx((tx) => voidExpense(tx, z.string().uuid().parse(ctx.params.id), reason, actorOf(ctx))) };
});
