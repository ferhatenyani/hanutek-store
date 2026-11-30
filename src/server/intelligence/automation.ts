import type { IntelResult } from "./engine";
import type { IntelDataset } from "./types";

/*
 * Automation READINESS (no automatic action is ever executed in this version).
 *
 *  - scope: individual ads only (never campaigns or ad sets, never budgets);
 *  - an ad "fails" an evaluation when the engine recommends considering a
 *    pause with high confidence; consecutive failures are counted;
 *  - a pause is only PROPOSED when every guard passes; with the defaults
 *    (global switch OFF, dry-run ON) every proposal is logged as skipped /
 *    dry-run, and the executor refuses unconditionally.
 */

export interface Guard {
  name: string;
  ok: boolean;
  detail: string;
}

export interface AutomationProposal {
  adId: string;
  action: "pause_ad";
  passed: boolean;
  consecutiveFailures: number;
  outcome: "none" | "skipped_guard" | "dry_run";
  guards: Guard[];
  reason: string;
}

const H = 3_600_000;

/** PURE: evaluation of every analysed ad against the pause rule and the guards. */
export function evaluateAutomation(ds: IntelDataset, result: IntelResult): AutomationProposal[] {
  const S = ds.settings;
  const A = ds.automation;
  const now = Date.parse(ds.asOf);
  return result.ads
    .map((ad) => {
      const rec = result.recommendations.find((r) => r.entityId === ad.adId && r.type === "consider_pause");
      const failing = Boolean(rec && rec.confidence === "high");
      const consecutive = failing ? (A.previousFailures[ad.adId] ?? 0) + 1 : 0;
      const last = A.recentActions.filter((x) => x.adId === ad.adId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      const sinceLast = last ? (now - Date.parse(last.createdAt)) / H : null;
      const executed = A.recentActions.filter((x) => x.adId === ad.adId && x.outcome === "executed");
      const sinceExecuted = executed.length ? (now - Math.max(...executed.map((x) => Date.parse(x.createdAt)))) / H : null;
      const guards: Guard[] = [
        { name: "scope_ad", ok: A.settings.scope === "ad", detail: "Portée limitée aux publicités individuelles" },
        { name: "global_switch", ok: A.settings.globalEnabled, detail: A.settings.globalEnabled ? "Automatisation activée" : "Automatisation désactivée (interrupteur général)" },
        { name: "kill_switch", ok: !A.settings.killSwitch, detail: A.settings.killSwitch ? "Arrêt d’urgence actif" : "Arrêt d’urgence inactif" },
        { name: "manual_override", ok: !A.overrides.some((o) => o.adId === ad.adId), detail: A.overrides.some((o) => o.adId === ad.adId) ? "Exclusion manuelle pour cette publicité" : "Aucune exclusion manuelle" },
        { name: "data_fresh", ok: !result.freshness.stale, detail: result.freshness.stale ? "Données Meta non à jour" : "Données à jour" },
        { name: "consecutive_failures", ok: consecutive >= S.consecutiveFailuresToPause, detail: `${consecutive} évaluation(s) défavorable(s) consécutive(s) sur ${S.consecutiveFailuresToPause} requise(s)` },
        { name: "cooldown", ok: sinceLast === null || sinceLast >= S.cooldownHours, detail: sinceLast === null ? "Aucune action récente" : `Dernière action il y a ${Math.floor(sinceLast)} h (délai ${S.cooldownHours} h)` },
        { name: "repeat_protection", ok: sinceExecuted === null || sinceExecuted >= S.repeatProtectionHours, detail: sinceExecuted === null ? "Aucune exécution récente" : `Action exécutée il y a ${Math.floor(sinceExecuted)} h` },
      ];
      const allOk = guards.every((g) => g.ok);
      const outcome: AutomationProposal["outcome"] = !failing ? "none" : !allOk ? "skipped_guard" : A.settings.dryRun ? "dry_run" : "dry_run";
      return {
        adId: ad.adId,
        action: "pause_ad" as const,
        passed: !failing,
        consecutiveFailures: consecutive,
        outcome,
        guards,
        reason: !failing ? "Pas de recommandation de pause à confiance élevée" : allOk ? "Toutes les conditions sont réunies — simulation uniquement (exécution désactivée dans cette version)" : `Bloqué : ${guards.filter((g) => !g.ok).map((g) => g.detail).join(" ; ")}`,
      };
    })
    .sort((a, b) => a.adId.localeCompare(b.adId));
}

/**
 * The only place that could ever act on Meta. Disabled: it refuses
 * unconditionally (no Meta write permission is requested, no call is made).
 */
export function executeAutomationAction(): never {
  throw new Error("Exécution automatique désactivée : aucune action n’est envoyée à Meta dans cette version.");
}
