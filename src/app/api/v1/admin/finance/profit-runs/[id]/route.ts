import { z } from "zod";
import { route } from "@/server/lib/http";
import { getProfitRun } from "@/server/finance/profit-runs";

/** A stored profit run: exactly the result computed at the time (never recomputed silently). */
export const GET = route<{ id: string }>({ auth: { permission: "finance:read" } }, async (ctx) => ({ run: await getProfitRun(z.string().uuid().parse(ctx.params.id)) }));
