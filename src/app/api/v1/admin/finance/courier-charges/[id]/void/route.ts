import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { z } from "zod";
import { voidSchema } from "@/server/validation-finance";
import { voidCharge } from "@/server/finance/courier-ledger";

export const POST = route<{ id: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const { reason } = await ctx.body(voidSchema);
  return { charge: await inTx((tx) => voidCharge(tx, z.string().uuid().parse(ctx.params.id), reason, actorOf(ctx))) };
});
