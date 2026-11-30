import { and, desc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { orders } from "@/server/db/schema";
import { courierEvents } from "@/server/db/schema-courier";
import { MAPPING_RESULT_VALUES, type MappingResult } from "@/lib/domain";

const query = z.object({
  result: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(",").filter((x): x is MappingResult => (MAPPING_RESULT_VALUES as readonly string[]).includes(x)) : [])),
  unreviewed: z.enum(["1", "0"]).optional(),
  order: z.string().trim().max(20).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/** Courier events (raw values + what the mapping did). ?result=unmapped,unknown_value,blocked_transition = the review queue. */
export const GET = route({ auth: { permission: "orders:read" } }, async (ctx) => {
  const q = ctx.query(query);
  const db = await getDb();
  const conds: SQL[] = [];
  if (q.result.length) conds.push(inArray(courierEvents.mappingResult, q.result));
  if (q.unreviewed === "1") conds.push(isNull(courierEvents.reviewedAt));
  if (q.order) conds.push(eq(orders.number, q.order.toUpperCase()));
  const rows = await db
    .select({ e: courierEvents, orderNumber: orders.number })
    .from(courierEvents)
    .leftJoin(orders, eq(orders.id, courierEvents.orderId))
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(desc(courierEvents.occurredAt))
    .limit(q.limit);
  return { items: rows.map(({ e, orderNumber }) => ({ ...e, raw: undefined, orderNumber })) };
});
