import { route } from "@/server/lib/http";
import { getDb } from "@/server/db/client";
import { capiDiagnostics } from "@/server/meta/capi/diagnostics";

/** Conversions API health: queue by event and status, recent errors, Purchase coverage and dedup checks. */
export const GET = route({ auth: { permission: "marketing:read" } }, async (ctx) => {
  const days = Math.min(90, Math.max(1, Number(ctx.url.searchParams.get("days") ?? 7) || 7));
  return capiDiagnostics(await getDb(), days);
});
