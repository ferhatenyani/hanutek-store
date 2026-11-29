import { z } from "zod";
import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { actorOf } from "@/server/lib/route-helpers";
import { runJob } from "@/server/jobs/runner";
import { syncAccounts, syncBreakdowns, syncEntities, syncInsights } from "@/server/meta/sync";

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "invalid_date");
const syncSchema = z
  .object({
    scope: z.enum(["accounts", "entities", "insights", "breakdowns", "all"]),
    accountId: z.string().uuid("invalid_id").optional(),
    from: isoDay.optional(),
    to: isoDay.optional(),
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "invalid_date", path: ["from"] })
  .refine((v) => !v.from || !v.to || (Date.parse(v.to) - Date.parse(v.from)) / 86_400_000 <= 400, { message: "invalid_date", path: ["to"] });

/** "Synchroniser maintenant" — same lease as the cron job, so runs never overlap. Read-only at Meta. */
export const POST = route({ auth: { permission: "marketing:write" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async (ctx) => {
  const b = await ctx.body(syncSchema);
  const actor = actorOf(ctx);
  const range = { accountId: b.accountId, from: b.from, to: b.to };
  const result = await runJob(
    "meta-sync",
    "manual",
    async () => {
      const out: Record<string, unknown> = {};
      if (b.scope === "accounts" || b.scope === "all") out.accounts = await syncAccounts("manual", actor);
      if (b.scope === "entities" || b.scope === "all") out.entities = await syncEntities("manual", actor, { accountId: b.accountId });
      if (b.scope === "insights" || b.scope === "all") out.insights = await syncInsights("manual", actor, range);
      if (b.scope === "breakdowns") out.breakdowns = await syncBreakdowns("manual", actor, range);
      return out;
    },
    30 * 60,
  );
  return { result };
});
