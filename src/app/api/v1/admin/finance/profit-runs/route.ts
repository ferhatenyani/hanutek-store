import { z } from "zod";
import { route } from "@/server/lib/http";
import { actorOf } from "@/server/lib/route-helpers";
import { createProfitRun, listProfitRuns } from "@/server/finance/profit-runs";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date");
const periodSchema = z
  .object({ from: isoDay, to: isoDay })
  .refine((v) => v.from <= v.to, { message: "invalid_date", path: ["from"] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 400, { message: "invalid_date", path: ["to"] });

export const GET = route({ auth: { permission: "finance:read" } }, async () => ({ items: await listProfitRuns() }));

/** "Calculer le bénéfice net": freezes the inputs of the period, computes and stores the full calculation. */
export const POST = route({ auth: { permission: "finance:write" } }, async (ctx) => {
  const { from, to } = await ctx.body(periodSchema);
  return Response.json(await createProfitRun(from, to, actorOf(ctx)), { status: 201 });
});
