import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { z } from "zod";
import { fxCorrectSchema } from "@/server/validation-finance";
import { correctFxRate } from "@/server/finance/fx";

/** Corrects a rate by superseding it (the original row is kept). */
export const POST = route<{ id: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(fxCorrectSchema);
  return Response.json({ rate: await inTx((tx) => correctFxRate(tx, z.string().uuid().parse(ctx.params.id), body, actorOf(ctx))) }, { status: 201 });
});
