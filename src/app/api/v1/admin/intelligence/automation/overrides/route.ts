import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { automationEntityOverrides } from "@/server/db/schema-intel";
import { audit } from "@/server/services/audit";

const schema = z.object({ adId: z.string().regex(/^\d{5,25}$/, "invalid_id"), kind: z.enum(["never_auto_pause", "manual_hold"]), reason: z.string().trim().max(300).optional() });

/** Manual override: an ad excluded from any automatic proposal. */
export const POST = route({ auth: { permission: "automation:manage" } }, async (ctx) => {
  const b = await ctx.body(schema);
  const actor = actorOf(ctx);
  return inTx(async (tx) => {
    const [row] = await tx.insert(automationEntityOverrides).values({ adId: b.adId, kind: b.kind, reason: b.reason ?? null, createdBy: actor.id }).onConflictDoNothing().returning();
    await audit(tx, actor, "automation.override", { type: "ad", id: b.adId }, { after: b });
    return Response.json({ override: row ?? null }, { status: 201 });
  });
});

export const DELETE = route({ auth: { permission: "automation:manage" } }, async (ctx) => {
  const b = await ctx.body(schema.pick({ adId: true, kind: true }));
  const actor = actorOf(ctx);
  return inTx(async (tx) => {
    await tx.update(automationEntityOverrides).set({ removedAt: new Date() }).where(and(eq(automationEntityOverrides.adId, b.adId), eq(automationEntityOverrides.kind, b.kind), isNull(automationEntityOverrides.removedAt)));
    await audit(tx, actor, "automation.override_removed", { type: "ad", id: b.adId }, { after: b });
    return { ok: true };
  });
});
