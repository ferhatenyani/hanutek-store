import { z } from "zod";
import { route } from "@/server/lib/http";
import { financeSummary } from "@/server/finance/profit-runs";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date");
const periodSchema = z
  .object({ from: isoDay, to: isoDay })
  .refine((v) => v.from <= v.to, { message: "invalid_date", path: ["from"] })
  .refine((v) => (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 400, { message: "invalid_date", path: ["to"] });

/**
 * Live profitability view for a period (orders PLACED in the period).
 * Never includes net profit: that is computed only by an explicit profit run.
 */
export const GET = route({ auth: { permission: "finance:read" } }, async (ctx) => {
  const { from, to } = ctx.query(periodSchema);
  return financeSummary(from, to);
});
