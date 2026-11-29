import "server-only";
import { createHash } from "node:crypto";
import { and, asc, desc, eq } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { courierCatalogVersions, courierMappingVersions, courierSituations, courierStates, courierStatusMappings } from "../db/schema-courier";
import { AppError } from "../lib/errors";
import { audit, type AuditActor } from "../services/audit";
import type { CourierProvider } from "@/lib/domain";
import { activateTemplate, type ActivationReport, type CatalogValues, type MappingRule } from "./mapping";
import type { ZrWorkflow } from "./zr/schemas";

/*
 * Courier status catalogue: loaded ONLY from the provider API for our tenant
 * (never seeded, never typed in). Versioned by content hash; history kept.
 */

/** Stable JSON: sorted keys, so the same workflow always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}
export const sha256Hex = (s: string) => createHash("sha256").update(s).digest("hex");

/** The workflow parcels follow: the default one, else the only one. */
export function pickWorkflow(workflows: ZrWorkflow[]): ZrWorkflow {
  if (workflows.length === 0) throw new AppError("UPSTREAM_ERROR", "ZR Express returned no workflow");
  return workflows.find((w) => w.isDefault) ?? workflows[0];
}

export async function activeCatalog(d: DbOrTx, provider: CourierProvider, tenantRef?: string) {
  const conds = [eq(courierCatalogVersions.provider, provider)];
  if (tenantRef) conds.push(eq(courierCatalogVersions.tenantRef, tenantRef));
  const [v] = await d
    .select()
    .from(courierCatalogVersions)
    .where(and(...conds))
    .orderBy(desc(courierCatalogVersions.fetchedAt), desc(courierCatalogVersions.version))
    .limit(1);
  return v ?? null;
}

export async function catalogValues(d: DbOrTx, catalogVersionId: string): Promise<CatalogValues> {
  const [states, situations] = await Promise.all([
    d.select({ name: courierStates.name }).from(courierStates).where(eq(courierStates.catalogVersionId, catalogVersionId)),
    d.select({ slug: courierSituations.slug }).from(courierSituations).where(eq(courierSituations.catalogVersionId, catalogVersionId)),
  ]);
  return { states: new Set(states.map((s) => s.name)), situations: new Set(situations.map((s) => s.slug)) };
}

export async function activeMapping(d: DbOrTx, provider: CourierProvider) {
  const [v] = await d
    .select()
    .from(courierMappingVersions)
    .where(eq(courierMappingVersions.provider, provider))
    .orderBy(desc(courierMappingVersions.version))
    .limit(1);
  if (!v) return null;
  const rules = await d
    .select()
    .from(courierStatusMappings)
    .where(eq(courierStatusMappings.mappingVersionId, v.id))
    .orderBy(asc(courierStatusMappings.position));
  return { version: v, rules };
}

async function insertMappingVersion(d: DbOrTx, provider: CourierProvider, catalogVersionId: string, rules: MappingRule[], note: string, actorId: string | null) {
  const [last] = await d
    .select({ version: courierMappingVersions.version })
    .from(courierMappingVersions)
    .where(eq(courierMappingVersions.provider, provider))
    .orderBy(desc(courierMappingVersions.version))
    .limit(1);
  const [v] = await d
    .insert(courierMappingVersions)
    .values({ provider, catalogVersionId, version: (last?.version ?? 0) + 1, note, createdBy: actorId })
    .returning();
  if (rules.length) await d.insert(courierStatusMappings).values(rules.map((r, i) => ({ ...r, mappingVersionId: v.id, position: i })));
  return v;
}

export interface ImportResult {
  created: boolean;
  catalogVersionId: string;
  version: number;
  newStates: string[];
  removedStates: string[];
  activation: ActivationReport | null;
}

/**
 * Stores a workflow fetched from the provider. When its content changed, a new
 * catalogue version is created and the mapping is re-bound to it: previous
 * rules are carried over when their values still exist, otherwise template v1
 * is activated against the new catalogue.
 */
export async function importCatalog(
  d: DbOrTx,
  input: { provider: CourierProvider; tenantRef: string; workflow: ZrWorkflow; raw: unknown },
  actor: AuditActor,
): Promise<ImportResult> {
  const w = input.workflow;
  const states = (w.states ?? []).filter((s) => s.name);
  const hash = sha256Hex(canonicalJson(input.raw));
  const [existing] = await d
    .select()
    .from(courierCatalogVersions)
    .where(and(eq(courierCatalogVersions.provider, input.provider), eq(courierCatalogVersions.tenantRef, input.tenantRef), eq(courierCatalogVersions.sha256, hash)));
  if (existing) return { created: false, catalogVersionId: existing.id, version: existing.version, newStates: [], removedStates: [], activation: null };

  const previous = await activeCatalog(d, input.provider, input.tenantRef);
  const prevValues = previous ? await catalogValues(d, previous.id) : null;
  const [last] = await d
    .select({ version: courierCatalogVersions.version })
    .from(courierCatalogVersions)
    .where(and(eq(courierCatalogVersions.provider, input.provider), eq(courierCatalogVersions.tenantRef, input.tenantRef)))
    .orderBy(desc(courierCatalogVersions.version))
    .limit(1);
  const [v] = await d
    .insert(courierCatalogVersions)
    .values({
      provider: input.provider,
      tenantRef: input.tenantRef,
      version: (last?.version ?? 0) + 1,
      workflowId: w.id,
      workflowName: w.name ?? null,
      sha256: hash,
      raw: input.raw as never,
      fetchedBy: actor.id,
    })
    .returning();

  const nameById = new Map(states.map((s) => [s.id, s.name!]));
  if (states.length) {
    await d.insert(courierStates).values(
      states.map((s) => ({
        catalogVersionId: v.id,
        stateId: s.id,
        name: s.name!,
        label: s.description ?? null,
        ranking: s.ranking ?? null,
        requirements: s.requirements ?? [],
        transitions: (s.transitions ?? []).map((t) => ({ to: nameById.get(t.toStateId) ?? t.toStateId, action: t.actionName ?? null })),
      })),
    );
  }
  const situations = states.flatMap((s) => (s.situations ?? []).filter((x) => x.slug).map((x) => ({ catalogVersionId: v.id, stateName: s.name!, slug: x.slug!, label: x.name ?? null, metadataType: x.metadataType ?? null })));
  if (situations.length) await d.insert(courierSituations).values(situations).onConflictDoNothing();

  const values = await catalogValues(d, v.id);
  const prior = await activeMapping(d, input.provider);
  let activation: ActivationReport | null = null;
  if (prior && prior.rules.length) {
    // carry over rules whose exact values still exist
    const kept = prior.rules.filter((r) => (r.kind === "state" ? values.states.has(r.stateName ?? "") : values.situations.has(r.situationSlug ?? "")));
    await insertMappingVersion(d, input.provider, v.id, kept.map(stripRule), `Catalogue v${v.version} : ${kept.length}/${prior.rules.length} règles conservées`, actor.id);
  } else {
    activation = activateTemplate(values);
    await insertMappingVersion(d, input.provider, v.id, activation.rules, "Modèle v1 activé sur le catalogue de ce compte", actor.id);
  }

  const newStates = prevValues ? [...values.states].filter((s) => !prevValues.states.has(s)) : [...values.states];
  const removedStates = prevValues ? [...prevValues.states].filter((s) => !values.states.has(s)) : [];
  await audit(d, actor, "courier.catalog_imported", { type: "courier_catalog", id: `${input.provider}:v${v.version}` }, { after: { workflow: w.name, states: values.states.size, newStates, removedStates } });
  return { created: true, catalogVersionId: v.id, version: v.version, newStates, removedStates, activation };
}

const stripRule = (r: MappingRule): MappingRule => ({
  kind: r.kind,
  stateName: r.stateName,
  situationSlug: r.situationSlug,
  isReturn: r.isReturn,
  parcelType: r.parcelType,
  internalStatus: r.internalStatus,
  issueReason: r.issueReason,
  failedAttemptFrom: r.failedAttemptFrom,
  fromTemplate: r.fromTemplate,
  enabled: r.enabled,
});

/**
 * Admin edit: replaces the active rules with a new mapping version. Every
 * referenced value must exist in the active catalogue — free text is refused.
 */
export async function replaceMapping(d: DbOrTx, provider: CourierProvider, rules: MappingRule[], note: string, actor: AuditActor) {
  const catalog = await activeCatalog(d, provider);
  if (!catalog) throw new AppError("CONFLICT", "No courier catalogue yet");
  const values = await catalogValues(d, catalog.id);
  const bad: Record<string, string> = {};
  rules.forEach((r, i) => {
    if (r.stateName && !values.states.has(r.stateName)) bad[`rules.${i}.stateName`] = "not_in_catalog";
    if (r.situationSlug && !values.situations.has(r.situationSlug)) bad[`rules.${i}.situationSlug`] = "not_in_catalog";
    if (r.failedAttemptFrom && !values.states.has(r.failedAttemptFrom)) bad[`rules.${i}.failedAttemptFrom`] = "not_in_catalog";
    if (r.kind === "state" && (!r.stateName || !r.internalStatus)) bad[`rules.${i}`] = "required";
    if (r.kind === "situation" && (!r.situationSlug || !r.issueReason)) bad[`rules.${i}`] = "required";
  });
  if (Object.keys(bad).length) throw new AppError("VALIDATION", "Value not present in the courier catalogue", { fields: bad });
  const v = await insertMappingVersion(d, provider, catalog.id, rules.map(stripRule), note, actor.id);
  await audit(d, actor, "courier.mapping_version", { type: "courier_mapping", id: `${provider}:v${v.version}` }, { after: { rules: rules.length, note } });
  return v;
}
