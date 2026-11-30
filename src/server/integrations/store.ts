import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb, type DbOrTx } from "../db/client";
import { integrationSecrets, integrationSettings } from "../db/schema-system";
import { AppError } from "../lib/errors";
import { last4, open, seal } from "../lib/secrets";
import { audit, type AuditActor } from "../services/audit";
import type { IntegrationProvider } from "@/lib/domain";

/*
 * Integration credentials + settings. Secrets are encrypted at rest and NEVER
 * returned by any API: callers get metadata (last 4 chars, dates) only. The
 * plaintext is decrypted server-side, just before an outbound call.
 */

export const SECRET_KINDS: Record<IntegrationProvider, readonly string[]> = {
  meta: ["system_user_token", "capi_token"],
  zr_express: ["api_key"],
};

/** Per-provider settings schemas (non-secret). Missing values = not configured; no business defaults are assumed. */
export const SETTINGS_SCHEMA = {
  zr_express: z.object({
    /** ZR "X-Tenant" id of OUR account (not the EL reference account). */
    tenantId: z.string().trim().uuid("invalid_id").optional(),
    baseUrl: z.string().trim().url("invalid_url").default("https://api.zrexpress.app/api/v1"),
    /** Also match parcels to orders on ZR externalId = our order number. */
    matchByExternalId: z.boolean().default(false),
    /** Webhooks stay disabled until ZR documents event types + signatures (see progress doc §C.2). */
    webhookDiagnostics: z.boolean().default(false),
  }),
  meta: z.object({
    businessId: z.string().trim().max(40).optional(),
    pixelId: z.string().trim().regex(/^\d{5,20}$/, "invalid_id").optional(),
    attributionWindows: z.array(z.enum(["1d_click", "7d_click", "28d_click", "1d_view", "7d_view"])).min(1).default(["7d_click", "1d_view"]),
    resyncDays: z.number().int().min(1).max(28).default(7),
    reportingTimezone: z.string().trim().default("Africa/Algiers"),
    /** Browser Pixel (loaded only after the visitor's consent). */
    pixelEnabled: z.boolean().default(false),
    /** Server-side Conversions API (needs the CAPI access token). */
    capiEnabled: z.boolean().default(false),
    /** Events Manager "Test events" code — events sent with it do not count in reporting. */
    testEventCode: z.string().trim().regex(/^[A-Za-z0-9]{0,40}$/, "invalid_code").optional(),
    /** Optional custom events after the Purchase (never named Purchase). Off by default. */
    lifecycleEvents: z.boolean().default(false),
    /** Customer-information keys sent (hashed) to the Conversions API — data minimisation. */
    matchKeys: z.array(z.enum(["em", "ph", "fn", "ln", "ct", "zp", "country", "external_id"])).default(["em", "ph", "fn", "ln", "ct", "zp", "country", "external_id"]),
  }),
} satisfies Record<IntegrationProvider, z.ZodType>;

export type ZrSettings = z.infer<typeof SETTINGS_SCHEMA.zr_express>;
export type MetaSettings = z.infer<typeof SETTINGS_SCHEMA.meta>;

function assertKind(provider: IntegrationProvider, kind: string) {
  if (!SECRET_KINDS[provider].includes(kind)) throw new AppError("VALIDATION", "Unknown credential kind", { fields: { kind: "invalid_id" } });
}

export async function setSecret(provider: IntegrationProvider, kind: string, value: string, actor: AuditActor, metadata: Record<string, unknown> = {}) {
  assertKind(provider, kind);
  const db = await getDb();
  const sealed = seal(value);
  return db.transaction(async (tx) => {
    await tx
      .update(integrationSecrets)
      .set({ revokedAt: new Date(), revokedBy: actor.id })
      .where(and(eq(integrationSecrets.provider, provider), eq(integrationSecrets.kind, kind), isNull(integrationSecrets.revokedAt)));
    const [row] = await tx
      .insert(integrationSecrets)
      .values({ provider, kind, ...sealed, last4: last4(value), metadata, createdBy: actor.id })
      .returning({ id: integrationSecrets.id, createdAt: integrationSecrets.createdAt, last4: integrationSecrets.last4 });
    // never put the secret (or its ciphertext) in the audit log
    await audit(tx, actor, "integration.credentials_set", { type: "integration", id: `${provider}:${kind}` }, { after: { last4: row.last4 } });
    return row;
  });
}

export async function revokeSecret(provider: IntegrationProvider, kind: string, actor: AuditActor) {
  assertKind(provider, kind);
  const db = await getDb();
  await db.transaction(async (tx) => {
    const rows = await tx
      .update(integrationSecrets)
      .set({ revokedAt: new Date(), revokedBy: actor.id })
      .where(and(eq(integrationSecrets.provider, provider), eq(integrationSecrets.kind, kind), isNull(integrationSecrets.revokedAt)))
      .returning({ id: integrationSecrets.id });
    if (rows.length) await audit(tx, actor, "integration.credentials_revoked", { type: "integration", id: `${provider}:${kind}` });
  });
}

/** Server-side only: the decrypted credential, or null when not configured. */
export async function readSecret(provider: IntegrationProvider, kind: string, d?: DbOrTx): Promise<string | null> {
  const db = d ?? (await getDb());
  const [row] = await db
    .select()
    .from(integrationSecrets)
    .where(and(eq(integrationSecrets.provider, provider), eq(integrationSecrets.kind, kind), isNull(integrationSecrets.revokedAt)));
  return row ? open(row) : null;
}

/** Safe-to-display credential facts. */
export async function secretsInfo(provider: IntegrationProvider) {
  const db = await getDb();
  const rows = await db
    .select({ kind: integrationSecrets.kind, last4: integrationSecrets.last4, metadata: integrationSecrets.metadata, createdAt: integrationSecrets.createdAt })
    .from(integrationSecrets)
    .where(and(eq(integrationSecrets.provider, provider), isNull(integrationSecrets.revokedAt)));
  return SECRET_KINDS[provider].map((kind) => {
    const r = rows.find((x) => x.kind === kind);
    return { kind, configured: Boolean(r), last4: r?.last4 ?? null, metadata: r?.metadata ?? {}, savedAt: r?.createdAt.toISOString() ?? null };
  });
}

export async function getSettings<P extends IntegrationProvider>(provider: P, d?: DbOrTx): Promise<{ enabled: boolean; config: z.infer<(typeof SETTINGS_SCHEMA)[P]> }> {
  const db = d ?? (await getDb());
  const [row] = await db.select().from(integrationSettings).where(eq(integrationSettings.provider, provider));
  const config = SETTINGS_SCHEMA[provider].parse(row?.config ?? {}) as z.infer<(typeof SETTINGS_SCHEMA)[P]>;
  return { enabled: row?.enabled ?? false, config };
}

export async function updateSettings(provider: IntegrationProvider, patch: { enabled?: boolean; config?: Record<string, unknown> }, actor: AuditActor) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const before = await getSettings(provider, tx);
    const merged = { ...before.config, ...(patch.config ?? {}) };
    const parsed = SETTINGS_SCHEMA[provider].safeParse(merged);
    if (!parsed.success) {
      const fields: Record<string, string> = {};
      for (const i of parsed.error.issues) fields[i.path.join(".") || "_"] ??= i.message;
      throw new AppError("VALIDATION", "Invalid settings", { fields });
    }
    const enabled = patch.enabled ?? before.enabled;
    await tx
      .insert(integrationSettings)
      .values({ provider, enabled, config: parsed.data, updatedBy: actor.id })
      .onConflictDoUpdate({ target: integrationSettings.provider, set: { enabled, config: parsed.data, updatedBy: actor.id, updatedAt: new Date() } });
    await audit(tx, actor, "integration.settings", { type: "integration", id: provider }, { before, after: { enabled, config: parsed.data } });
    return { enabled, config: parsed.data };
  });
}
