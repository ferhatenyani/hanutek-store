import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { metaAds, metaAdsets, metaCampaigns, metaCreatives } from "@/server/db/schema-meta";

const q = z.object({ level: z.enum(["campaign", "adset", "ad", "creative"]), accountId: z.string().uuid("invalid_id").optional() });
const TABLE = { campaign: metaCampaigns, adset: metaAdsets, ad: metaAds, creative: metaCreatives } as const;

/** Synchronised Meta entities (names, statuses, budgets in the account currency). */
export const GET = route({ auth: { permission: "marketing:read" } }, async (ctx) => {
  const { level, accountId } = ctx.query(q);
  const t = TABLE[level];
  const db = await getDb();
  const rows = await db
    .select()
    .from(t)
    .where(accountId ? eq(t.adAccountId, accountId) : undefined)
    .orderBy(desc(t.lastSyncedAt))
    .limit(2000);
  return { items: rows.map((r) => ({ ...r, raw: undefined })) };
});
