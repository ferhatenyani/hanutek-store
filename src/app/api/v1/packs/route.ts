import { route, json } from "@/server/lib/http";
import { packListQuery } from "@/server/validation";
import { listPacks } from "@/server/services/packs";

export const GET = route({ auth: "none" }, async (ctx) => {
  const data = await listPacks(ctx.query(packListQuery));
  return json(data, { headers: { "cache-control": "public, max-age=30, s-maxage=120, stale-while-revalidate=600" } });
});
