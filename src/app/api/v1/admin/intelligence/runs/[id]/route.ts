import { z } from "zod";
import { route } from "@/server/lib/http";
import { getRunWithRecommendations } from "@/server/intelligence/runs";

export const GET = route<{ id: string }>({ auth: { permission: "marketing:read" } }, async (ctx) => getRunWithRecommendations(z.string().uuid().parse(ctx.params.id)));
