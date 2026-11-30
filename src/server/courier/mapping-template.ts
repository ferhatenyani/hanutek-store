import type { IssueReason, OrderStatusId } from "@/lib/domain";

/*
 * Mapping TEMPLATE v1 — approved by the owner on 2026-11-29 "as long as it
 * uses real statuses from ZR". The template is written against the official
 * values seen in a ZR workflow (reference snapshot docs/reference/zr-express),
 * but a rule is ACTIVATED only when its exact state name / situation slug
 * exists in the catalogue fetched from OUR tenant. Rules whose values are
 * absent stay inactive; catalogue values with no rule stay "non mappé".
 *
 * Deliberately unmapped (kept raw): ZR pre-confirmation stages (our own
 * confirmation is authoritative), refund and exchange flows, exchange parcels.
 */

export interface StateRule {
  kind: "state";
  stateName: string;
  /** null = any */
  isReturn: boolean | null;
  internalStatus: OrderStatusId;
  /** A failed delivery attempt when the parcel arrives here from this state. */
  failedAttemptFrom?: string;
}
export interface SituationRule {
  kind: "situation";
  situationSlug: string;
  issueReason: IssueReason;
}
export type TemplateRule = StateRule | SituationRule;

const forward = (stateName: string, internalStatus: OrderStatusId, extra: Partial<StateRule> = {}): StateRule => ({
  kind: "state",
  stateName,
  isReturn: false,
  internalStatus,
  ...extra,
});
const onReturn = (stateName: string, internalStatus: OrderStatusId): StateRule => ({ kind: "state", stateName, isReturn: true, internalStatus });

/** Parcel types the template applies to; others (exchange, exchange-return) stay unmapped. */
export const TEMPLATE_PARCEL_TYPE = "standard";

export const MAPPING_TEMPLATE_V1: TemplateRule[] = [
  forward("commande_confirmee", "confirmed"),
  forward("en_preparation", "packed"),
  forward("pret_a_expedier", "packed"),
  forward("confirme_au_bureau", "shipped", { failedAttemptFrom: "sortie_en_livraison" }),
  forward("confirme_chez_partenaire", "shipped", { failedAttemptFrom: "sortie_en_livraison" }),
  forward("dispatch", "in_transit"),
  forward("vers_wilaya", "in_transit"),
  forward("en_livraison", "out_for_delivery"),
  forward("sortie_en_livraison", "out_for_delivery"),
  // encaisse / recouvert: delivered only — NO financial meaning (unverified)
  forward("livre", "delivered"),
  forward("encaisse", "delivered"),
  forward("recouvert", "delivered"),
  // isReturn = true is ZR's return flag: back with us at these two states
  onReturn("recupere_par_fournisseur", "returned"),
  onReturn("reinjecte_dans_stock", "returned"),
  // any other state while isReturn = true → return in progress (expanded per catalogue state at activation)
  { kind: "state", stateName: "*", isReturn: true, internalStatus: "return_in_progress" },
  { kind: "situation", situationSlug: "injoignable", issueReason: "unreachable" },
  { kind: "situation", situationSlug: "ne_repond_pas_1", issueReason: "unreachable" },
  { kind: "situation", situationSlug: "ne_repond_pas_2", issueReason: "unreachable" },
  { kind: "situation", situationSlug: "ne_repond_pas_3", issueReason: "unreachable" },
  { kind: "situation", situationSlug: "commande_anullee", issueReason: "cancelled_by_customer" },
  { kind: "situation", situationSlug: "commune_erronee", issueReason: "wrong_address" },
];

/** States the "*" return rule must never cover (out-of-scope refund / exchange flows). */
export const RETURN_WILDCARD_EXCLUDED = new Set([
  "recupere_par_fournisseur",
  "reinjecte_dans_stock",
  "remboursement_reinjecte",
  "en_attente_dechange",
  "colis_recupere",
  "retour_sous_traitant",
  "attente_recuperation_fournisseur",
]);
