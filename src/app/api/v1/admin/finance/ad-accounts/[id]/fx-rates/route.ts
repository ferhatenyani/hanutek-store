import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import { fxRateSchema } from "@/server/validation-finance";
import { addFxRate, listFxRates } from "@/server/finance/fx";

const id = (p: { id: string }) => z.string().uuid().parse(p.id);

/** Rate history of ONE ad account (every row kept, corrections included). */
export const GET = route<{ id: string }>({ auth: { permission: "finance:read" } }, async (ctx) => {
  const rows = await listFxRates(await getDb(), id(ctx.params));
  const superseded = new Set(rows.map((r) => r.supersedesId).filter(Boolean));
  return { items: rows.map((r) => ({ ...r, superseded: superseded.has(r.id) })) };
});

export const POST = route<{ id: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(fxRateSchema);
  return Response.json({ rate: await inTx((tx) => addFxRate(tx, id(ctx.params), body, actorOf(ctx))) }, { status: 201 });
});
