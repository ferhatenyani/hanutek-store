import { z } from "zod";
import { route } from "@/server/lib/http";
import { actorOf } from "@/server/lib/route-helpers";
import { createIntelligenceRun, listRuns } from "@/server/intelligence/runs";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date");
const runSchema = z
  .object({ from: isoDay, to: isoDay, compareFrom: isoDay.optional(), compareTo: isoDay.optional() })
  .refine((v) => v.from <= v.to, { message: "invalid_date", path: ["from"] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 180, { message: "invalid_date", path: ["to"] })
  .refine((v) => (!v.compareFrom && !v.compareTo) || (v.compareFrom && v.compareTo && v.compareFrom <= v.compareTo), { message: "invalid_date", path: ["compareFrom"] });

export const GET = route({ auth: { permission: "marketing:read" } }, async () => ({ items: await listRuns() }));

/** Runs the analysis on a period: inputs frozen, recommendations stored, automation readiness logged (no action). */
export const POST = route({ auth: { permission: "marketing:write" } }, async (ctx) => {
  const body = await ctx.body(runSchema);
  return Response.json(await createIntelligenceRun(body, actorOf(ctx)), { status: 201 });
});
