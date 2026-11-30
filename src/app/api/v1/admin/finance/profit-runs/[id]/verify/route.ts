import { z } from "zod";
import { route } from "@/server/lib/http";
import { verifyProfitRun } from "@/server/finance/profit-runs";

/** Recomputes the run from its frozen snapshot and compares the hashes (reproducibility check). */
export const POST = route<{ id: string }>({ auth: { permission: "finance:read" } }, async (ctx) => verifyProfitRun(z.string().uuid().parse(ctx.params.id)));
