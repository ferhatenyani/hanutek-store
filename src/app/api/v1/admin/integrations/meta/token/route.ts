import { z } from "zod";
import { route } from "@/server/lib/http";
import { LIMITS } from "@/server/lib/rate-limit";
import { actorOf } from "@/server/lib/route-helpers";
import { revokeSecret, secretsInfo } from "@/server/integrations/store";
import { saveSystemUserToken } from "@/server/meta/sync";

const tokenSchema = z.object({ token: z.string().trim().min(20, "too_short").max(1000, "too_long") });

/**
 * Business Manager System User token (Marketing API, read-only scope ads_read).
 * Validated against Meta (GET /me + /me/permissions) before being stored encrypted.
 * Write-only: never returned.
 */
export const PUT = route({ auth: { permission: "integrations:manage" }, limits: [{ limit: LIMITS.integrationCall, perUser: true }] }, async (ctx) => {
  const { token } = await ctx.body(tokenSchema);
  const facts = await saveSystemUserToken(token, actorOf(ctx));
  return { token: facts, credentials: await secretsInfo("meta") };
});

export const DELETE = route({ auth: { permission: "integrations:manage" } }, async (ctx) => {
  await revokeSecret("meta", "system_user_token", actorOf(ctx));
  return { credentials: await secretsInfo("meta") };
});
