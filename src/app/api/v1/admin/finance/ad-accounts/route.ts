import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { metaAdAccounts } from "@/server/db/schema-meta";
import { adAccountCreateSchema } from "@/server/validation-finance";
import { createAdAccount } from "@/server/finance/fx";

export const GET = route({ auth: { permission: "finance:read" } }, async () => {
  const db = await getDb();
  const rows = await db.select().from(metaAdAccounts).orderBy(desc(metaAdAccounts.createdAt));
  return {
    items: rows.map((a) => ({
      ...a,
      raw: undefined,
      currencyMismatch: Boolean(a.configuredCurrency && a.metaReportedCurrency && a.configuredCurrency !== a.metaReportedCurrency),
    })),
  };
});

/** Registers an ad account by its Meta id (placeholder until the M3 sync enriches it). */
export const POST = route({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(adAccountCreateSchema);
  return Response.json({ account: await inTx((tx) => createAdAccount(tx, body, actorOf(ctx))) }, { status: 201 });
});
