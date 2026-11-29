import { z } from "zod";
import { route } from "@/server/lib/http";
import { verifyIntelligenceRun } from "@/server/intelligence/runs";

/** Recomputes the run from its frozen snapshot: identical hashes prove reproducibility. */
export const POST = route<{ id: string }>({ auth: { permission: "marketing:read" } }, async (ctx) => verifyIntelligenceRun(z.string().uuid().parse(ctx.params.id)));
