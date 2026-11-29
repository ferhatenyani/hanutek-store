import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { courierTransferLines, transferAllocations } from "@/server/db/schema-finance";
import { transferBalance } from "@/server/finance/courier-ledger";

export const GET = route<{ id: string }>({ auth: { permission: "finance:read" } }, async (ctx) => {
  const id = z.string().uuid().parse(ctx.params.id);
  const db = await getDb();
  const bal = await transferBalance(db, id);
  const [allocations, lines] = await Promise.all([
    db
      .select({ a: transferAllocations, orderNumber: orders.number })
      .from(transferAllocations)
      .leftJoin(orders, eq(orders.id, transferAllocations.orderId))
      .where(eq(transferAllocations.transferId, id))
      .orderBy(desc(transferAllocations.createdAt)),
    db.select().from(courierTransferLines).where(eq(courierTransferLines.transferId, id)),
  ]);
  return { ...bal, allocations: allocations.map(({ a, orderNumber }) => ({ ...a, orderNumber })), lines };
});
