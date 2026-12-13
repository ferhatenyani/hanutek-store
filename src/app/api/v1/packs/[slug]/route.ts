import { route, json, validate } from "@/server/lib/http";
import { notFound } from "@/server/lib/errors";
import { slug as slugSchema } from "@/server/validation";
import { getPackBySlug, relatedPacks } from "@/server/services/packs";

export const GET = route<{ slug: string }>({ auth: "none" }, async (ctx) => {
  const pack = await getPackBySlug(validate(slugSchema, ctx.params.slug));
  if (!pack) throw notFound("Pack");
  const related = await relatedPacks(pack.id);
  return json({ pack, related }, { headers: { "cache-control": "public, max-age=30, s-maxage=120, stale-while-revalidate=600" } });
});
