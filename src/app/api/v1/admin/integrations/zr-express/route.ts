import { route } from "@/server/lib/http";
import { actorOf } from "@/server/lib/route-helpers";
import { LIMITS } from "@/server/lib/rate-limit";
import { zrCredentialsSchema } from "@/server/validation-finance";
import { revokeSecret, secretsInfo, setSecret, updateSettings } from "@/server/integrations/store";
import { zrStatus } from "@/server/courier/zr/provider";

/** ZR Express credentials of OUR account. The API key is write-only: it is never returned. */
export const GET = route({ auth: { permission: "integrations:manage" } }, async () => ({
  status: await zrStatus(),
  credentials: await secretsInfo("zr_express"),
}));

export const PUT = route({ auth: { permission: "integrations:manage" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async (ctx) => {
  const body = await ctx.body(zrCredentialsSchema);
  const actor = actorOf(ctx);
  await updateSettings("zr_express", { enabled: true, config: { tenantId: body.tenantId, ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}) } }, actor);
  await setSecret("zr_express", "api_key", body.apiKey, actor);
  return { status: await zrStatus(), credentials: await secretsInfo("zr_express") };
});

export const DELETE = route({ auth: { permission: "integrations:manage" } }, async (ctx) => {
  const actor = actorOf(ctx);
  await revokeSecret("zr_express", "api_key", actor);
  await updateSettings("zr_express", { enabled: false }, actor);
  return { status: await zrStatus() };
});
