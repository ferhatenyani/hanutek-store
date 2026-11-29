import { desc, isNull } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/lib/http";
import { actorOf } from "@/server/lib/route-helpers";
import { getDb } from "@/server/db/client";
import { automationActions, automationEntityOverrides } from "@/server/db/schema-intel";
import { automationState, saveAutomationSettings } from "@/server/intelligence/runs";

const schema = z.object({ globalEnabled: z.boolean().optional(), killSwitch: z.boolean().optional(), dryRun: z.boolean().optional() }).strict();

/** Automation readiness: switches, exclusions and the full action log. No action is ever executed in this version. */
export const GET = route({ auth: { permission: "automation:manage" } }, async () => {
  const db = await getDb();
  const [settings, overrides, actions] = await Promise.all([
    automationState(db),
    db.select().from(automationEntityOverrides).where(isNull(automationEntityOverrides.removedAt)),
    db.select().from(automationActions).orderBy(desc(automationActions.createdAt)).limit(200),
  ]);
  return { settings, overrides, actions, executionEnabled: false, scope: "ad" };
});

export const PUT = route({ auth: { permission: "automation:manage" } }, async (ctx) => ({ settings: await saveAutomationSettings(await ctx.body(schema), actorOf(ctx)), executionEnabled: false }));
