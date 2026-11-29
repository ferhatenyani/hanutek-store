import { z } from "zod";
import { route } from "@/server/lib/http";
import { AppError } from "@/server/lib/errors";
import { actorOf } from "@/server/lib/route-helpers";
import { getSettings, readSecret, revokeSecret, secretsInfo, setSecret, updateSettings } from "@/server/integrations/store";
import { META_URL_PARAMETERS } from "@/lib/tracking-shared";

const metaPutSchema = z.object({
  pixelId: z.string().trim().regex(/^\d{5,20}$/, "invalid_id").optional(),
  pixelEnabled: z.boolean().optional(),
  capiEnabled: z.boolean().optional(),
  testEventCode: z.string().trim().regex(/^[A-Za-z0-9]{0,40}$/, "invalid_code").optional(),
  lifecycleEvents: z.boolean().optional(),
  matchKeys: z.array(z.enum(["em", "ph", "fn", "ln", "ct", "zp", "country", "external_id"])).optional(),
  /** Conversions API access token (Events Manager → dataset → settings). Write-only. */
  capiToken: z.string().trim().min(20, "too_short").max(1000, "too_long").optional(),
});

async function view() {
  const { enabled, config } = await getSettings("meta");
  return { enabled, config, credentials: await secretsInfo("meta"), urlParameters: META_URL_PARAMETERS };
}

/** Meta Pixel / Conversions API settings. Tokens are write-only (never returned). */
export const GET = route({ auth: { permission: "integrations:manage" } }, view);

export const PUT = route({ auth: { permission: "integrations:manage" } }, async (ctx) => {
  const { capiToken, ...config } = await ctx.body(metaPutSchema);
  const actor = actorOf(ctx);
  const next = { ...(await getSettings("meta")).config, ...config };
  if ((next.pixelEnabled || next.capiEnabled) && !next.pixelId) throw new AppError("VALIDATION", "Pixel id required", { fields: { pixelId: "required" } });
  if (next.capiEnabled && !capiToken && !(await readSecret("meta", "capi_token"))) {
    throw new AppError("VALIDATION", "CAPI token required", { fields: { capiToken: "required" } });
  }
  if (capiToken) await setSecret("meta", "capi_token", capiToken, actor);
  await updateSettings("meta", { enabled: Boolean(next.pixelEnabled || next.capiEnabled), config }, actor);
  return view();
});

/** Removes the Conversions API token and turns the Conversions API off. */
export const DELETE = route({ auth: { permission: "integrations:manage" } }, async (ctx) => {
  const actor = actorOf(ctx);
  await revokeSecret("meta", "capi_token", actor);
  await updateSettings("meta", { config: { capiEnabled: false } }, actor);
  return view();
});
