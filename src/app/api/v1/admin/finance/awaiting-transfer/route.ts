import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { awaitingTransfer } from "@/server/finance/courier-ledger";

/** Delivered orders waiting for their transfer, oldest first, with age in days (no fixed deadline assumed). */
export const GET = route({ auth: { permission: "finance:read" } }, async () => ({ items: await awaitingTransfer(await getDb()) }));
