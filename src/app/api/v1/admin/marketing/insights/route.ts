import { z } from "zod";
import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { aggregateInsights } from "@/server/meta/insights";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date");
const q = z.object({
  level: z.enum(["account", "campaign", "adset", "ad"]).default("campaign"),
  from: isoDay,
  to: isoDay,
  accountId: z.string().uuid("invalid_id").optional(),
});

/**
 * Meta-ATTRIBUTED performance, in the ad account currency, as reported by Meta.
 * Not backend orders, not profitability (see the finance engine).
 */
export const GET = route({ auth: { permission: "marketing:read" } }, async (ctx) => {
  const p = ctx.query(q);
  return aggregateInsights(await getDb(), p);
});
