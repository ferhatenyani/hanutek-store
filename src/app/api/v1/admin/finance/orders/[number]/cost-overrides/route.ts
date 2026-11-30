import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { costOverrideSchema } from "@/server/validation-finance";
import { addCostOverride } from "@/server/finance/costs";

export const POST = route<{ number: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(costOverrideSchema);
  return Response.json({ override: await inTx((tx) => addCostOverride(tx, ctx.params.number.slice(0, 20), body, actorOf(ctx))) }, { status: 201 });
});
