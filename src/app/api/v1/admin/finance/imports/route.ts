import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { settlementImports } from "@/server/db/schema-finance";
import { settlementImportSchema } from "@/server/validation-finance";
import { createSettlementImport } from "@/server/finance/courier-ledger";

export const GET = route({ auth: { permission: "finance:read" } }, async () => {
  const db = await getDb();
  const rows = await db
    .select({
      id: settlementImports.id,
      fileName: settlementImports.fileName,
      status: settlementImports.status,
      rowCount: settlementImports.rowCount,
      header: settlementImports.header,
      parserId: settlementImports.parserId,
      createdAt: settlementImports.createdAt,
    })
    .from(settlementImports)
    .orderBy(desc(settlementImports.createdAt))
    .limit(200);
  return { items: rows };
});

/** Stores a settlement file RAW until a parser for the real ZR export format exists. */
export const POST = route({ auth: { permission: "finance:write" }, maxBody: 5 * 1024 * 1024 }, async (ctx) => {
  const body = await ctx.body(settlementImportSchema);
  return Response.json({ import: await inTx((tx) => createSettlementImport(tx, { provider: "zr_express", ...body }, actorOf(ctx))) }, { status: 201 });
});
