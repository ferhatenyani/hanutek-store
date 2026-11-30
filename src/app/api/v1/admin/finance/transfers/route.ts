import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { desc, sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { courierTransfers } from "@/server/db/schema-finance";
import { transferSchema } from "@/server/validation-finance";
import { addTransferLines, recordTransfer } from "@/server/finance/courier-ledger";

export const GET = route({ auth: { permission: "finance:read" } }, async () => {
  const db = await getDb();
  const rows = await db
    .select({
      t: courierTransfers,
      allocated: sql<number>`(select coalesce(sum(a.amount), 0)::int from transfer_allocations a where a.transfer_id = ${courierTransfers.id})`,
    })
    .from(courierTransfers)
    .orderBy(desc(courierTransfers.transferDate), desc(courierTransfers.createdAt))
    .limit(500);
  return { items: rows.map(({ t, allocated }) => ({ ...t, raw: undefined, allocated: Number(allocated), unallocated: t.amount - Number(allocated) })) };
});

/** Records cash received from the courier (manual entry), optionally with its per-parcel lines. */
export const POST = route({ auth: { permission: "finance:write" }, maxBody: 1024 * 1024 }, async (ctx) => {
  const { lines, ...body } = await ctx.body(transferSchema);
  const out = await inTx(async (tx) => {
    const transfer = await recordTransfer(tx, { provider: "zr_express", source: "manual", ...body }, actorOf(ctx));
    const matched = lines?.length ? await addTransferLines(tx, transfer.id, lines) : [];
    return { transfer, lines: matched };
  });
  return Response.json(out, { status: 201 });
});
