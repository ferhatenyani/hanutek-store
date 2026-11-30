import type { IssueReason, MappingResult, OrderStatusId } from "@/lib/domain";
import { MAPPING_TEMPLATE_V1, RETURN_WILDCARD_EXCLUDED, TEMPLATE_PARCEL_TYPE } from "./mapping-template";

/*
 * PURE courier-status mapping. No database, no clock: the same (event,
 * rules, catalogue, order state) always gives the same decision.
 */

export interface MappingRule {
  kind: "state" | "situation";
  stateName: string | null;
  situationSlug: string | null;
  isReturn: boolean | null;
  parcelType: string | null;
  internalStatus: OrderStatusId | null;
  issueReason: IssueReason | null;
  failedAttemptFrom: string | null;
  fromTemplate: boolean;
  enabled: boolean;
}

export interface CatalogValues {
  states: Set<string>;
  situations: Set<string>;
}

export interface RawCourierEvent {
  stateName: string | null;
  previousStateName?: string | null;
  situationSlug?: string | null;
  isReturn?: boolean | null;
  parcelType?: string | null;
}

export interface Resolution {
  status: OrderStatusId | null;
  reason: IssueReason | null;
  failedAttempt: boolean;
  /** unknown_value when a value is absent from the catalogue; unmapped when nothing matched. */
  result: "mapped" | "unmapped" | "unknown_value";
  detail: string | null;
}

const matches = <T>(rule: T | null, value: T | null | undefined) => rule === null || rule === (value ?? null);

export function resolveMapping(ev: RawCourierEvent, rules: MappingRule[], catalog: CatalogValues): Resolution {
  const unknown: string[] = [];
  if (!ev.stateName || !catalog.states.has(ev.stateName)) unknown.push(`état « ${ev.stateName ?? "(vide)"} »`);
  if (ev.situationSlug && !catalog.situations.has(ev.situationSlug)) unknown.push(`situation « ${ev.situationSlug} »`);
  if (unknown.length) return { status: null, reason: null, failedAttempt: false, result: "unknown_value", detail: `Absent du catalogue : ${unknown.join(", ")}` };

  const live = rules.filter((r) => r.enabled);
  const stateRule = live.find(
    (r) => r.kind === "state" && r.stateName === ev.stateName && matches(r.isReturn, ev.isReturn ?? false) && matches(r.parcelType, ev.parcelType),
  );
  const situationRule = ev.situationSlug
    ? live.find((r) => r.kind === "situation" && r.situationSlug === ev.situationSlug && matches(r.stateName, ev.stateName))
    : undefined;

  let status = stateRule?.internalStatus ?? null;
  const failedAttempt = Boolean(stateRule?.failedAttemptFrom && ev.previousStateName === stateRule.failedAttemptFrom);
  // back at the office after "sortie en livraison": the parcel is in transit again, not newly shipped
  if (failedAttempt) status = "in_transit";
  const reason = situationRule?.issueReason ?? null;
  if (!status && !reason) return { status: null, reason: null, failedAttempt: false, result: "unmapped", detail: null };
  return { status, reason, failedAttempt, result: "mapped", detail: null };
}

export interface Decision {
  result: MappingResult;
  /** Status to apply (only when result = applied). */
  apply: OrderStatusId | null;
}

/**
 * Safety rules: apply only an allowed transition; never move backwards on an
 * older event; unmapped / unknown values never change the order.
 */
export function decide(
  resolution: Resolution,
  current: OrderStatusId,
  transitions: Record<OrderStatusId, OrderStatusId[]>,
  occurredAt: Date,
  lastAppliedAt: Date | null,
): Decision {
  if (resolution.result === "unknown_value") return { result: "unknown_value", apply: null };
  if (resolution.result === "unmapped") return { result: "unmapped", apply: null };
  if (!resolution.status) return { result: "no_change", apply: null }; // reason-only (situation) event
  if (lastAppliedAt && occurredAt.getTime() < lastAppliedAt.getTime()) return { result: "stale", apply: null };
  if (resolution.status === current) return { result: "no_change", apply: null };
  if (transitions[current].includes(resolution.status)) return { result: "applied", apply: resolution.status };
  // a step the order has already passed (e.g. full history replayed on the first poll): nothing to review
  if (reachable(resolution.status, current, transitions)) return { result: "no_change", apply: null };
  return { result: "blocked_transition", apply: null };
}

/** True when `to` can be reached from `from` through allowed transitions (BFS). */
function reachable(from: OrderStatusId, to: OrderStatusId, transitions: Record<OrderStatusId, OrderStatusId[]>): boolean {
  const seen = new Set<OrderStatusId>([from]);
  const queue = [from];
  while (queue.length) {
    for (const next of transitions[queue.shift()!] ?? []) {
      if (next === to) return true;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

// ------------------------------------------------------------ template activation

export interface ActivationReport {
  rules: MappingRule[];
  /** Template rules whose state/situation does not exist in this catalogue (left inactive). */
  inactiveTemplateRules: string[];
  /** Catalogue states with no rule at all → "non mappé". */
  unmappedStates: string[];
}

/** Instantiates template v1 against a real catalogue: only exact values present in it become rules. */
export function activateTemplate(catalog: CatalogValues): ActivationReport {
  const rules: MappingRule[] = [];
  const inactive: string[] = [];
  const base = { situationSlug: null, issueReason: null, failedAttemptFrom: null, fromTemplate: true, enabled: true } as const;
  for (const t of MAPPING_TEMPLATE_V1) {
    if (t.kind === "situation") {
      if (catalog.situations.has(t.situationSlug)) {
        rules.push({ ...base, kind: "situation", stateName: null, situationSlug: t.situationSlug, isReturn: null, parcelType: null, internalStatus: null, issueReason: t.issueReason });
      } else inactive.push(`situation:${t.situationSlug}`);
      continue;
    }
    if (t.stateName === "*") {
      for (const name of [...catalog.states].sort()) {
        if (RETURN_WILDCARD_EXCLUDED.has(name)) continue;
        if (rules.some((r) => r.kind === "state" && r.stateName === name && r.isReturn === true)) continue;
        rules.push({ ...base, kind: "state", stateName: name, isReturn: true, parcelType: TEMPLATE_PARCEL_TYPE, internalStatus: t.internalStatus });
      }
      continue;
    }
    if (!catalog.states.has(t.stateName)) {
      inactive.push(`state:${t.stateName}${t.isReturn ? " (retour)" : ""}`);
      continue;
    }
    rules.push({
      ...base,
      kind: "state",
      stateName: t.stateName,
      isReturn: t.isReturn,
      parcelType: TEMPLATE_PARCEL_TYPE,
      internalStatus: t.internalStatus,
      failedAttemptFrom: t.failedAttemptFrom && catalog.states.has(t.failedAttemptFrom) ? t.failedAttemptFrom : null,
    });
  }
  const covered = new Set(rules.filter((r) => r.kind === "state" && r.isReturn !== true).map((r) => r.stateName));
  const unmappedStates = [...catalog.states].filter((s) => !covered.has(s)).sort();
  return { rules, inactiveTemplateRules: inactive, unmappedStates };
}
