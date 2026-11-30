import { z } from "zod";
import { route } from "@/server/lib/http";
import { actorOf } from "@/server/lib/route-helpers";
import { setRecommendationStatus } from "@/server/intelligence/runs";

const schema = z.object({ status: z.enum(["open", "acknowledged", "dismissed"]) });

export const PATCH = route<{ id: string }>({ auth: { permission: "marketing:write" } }, async (ctx) => {
  const { status } = await ctx.body(schema);
  return { recommendation: await setRecommendationStatus(z.string().uuid().parse(ctx.params.id), status, actorOf(ctx)) };
});
