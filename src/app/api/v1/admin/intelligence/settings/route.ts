import { z } from "zod";
import { route } from "@/server/lib/http";
import { actorOf } from "@/server/lib/route-helpers";
import { getDb } from "@/server/db/client";
import { currentIntelSettings, saveIntelSettings } from "@/server/intelligence/runs";

const n = (min: number, max: number) => z.number({ message: "invalid_number" }).min(min).max(max);
const patch = z
  .object({
    confidence: z.union([z.literal(0.9), z.literal(0.95), z.literal(0.99)]),
    minImpressions: n(0, 10_000_000).int(),
    minClicks: n(0, 1_000_000).int(),
    minConversions: n(0, 100_000).int(),
    minSpendDzd: n(0, 100_000_000).int(),
    minBackendOrders: n(0, 100_000).int(),
    attributionDelayDays: n(0, 28).int(),
    maxDataAgeHours: n(1, 720),
    anomalyZ: n(1, 20),
    historyDays: n(7, 90).int(),
    fatigueFrequency: n(1, 50),
    materialChange: n(0, 5),
    minDeliveryRate: n(0, 1),
    minConfirmationRate: n(0, 1),
    divergenceTolerance: n(0, 10),
    scalingUtilisation: n(0, 2),
    consecutiveFailuresToPause: n(1, 30).int(),
    cooldownHours: n(0, 2160),
    repeatProtectionHours: n(0, 8760),
  })
  .partial()
  .strict();
const putSchema = z.object({ settings: patch, note: z.string().trim().min(1, "required").max(300) });

/** Versioned rule thresholds of the intelligence engine (every change is a new audited version). */
export const GET = route({ auth: { permission: "marketing:read" } }, async () => currentIntelSettings(await getDb()));

export const PUT = route({ auth: { permission: "marketing:write" } }, async (ctx) => {
  const { settings, note } = await ctx.body(putSchema);
  return saveIntelSettings(settings, note, actorOf(ctx));
});
