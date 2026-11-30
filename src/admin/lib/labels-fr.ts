/**
 * French labels for the admin application and everything it produces
 * (CSV / Markdown / XLSX exports, reports). Single source: never duplicate a
 * status label elsewhere. Ids come from src/lib/domain.ts; this module maps
 * them to display text only. Plain module (no "use client") so server-side
 * exports and report renderers can import it too.
 *
 * Exhaustiveness is enforced by the Record<…> types and by tests/labels.test.ts.
 */
import type {
  CourierChargeType,
  CostType,
  EvidenceType,
  IssueReason,
  MappingResult,
  OrderStatusId,
  SettlementStatus,
  VerificationStatus,
} from "@/lib/domain";

export type Tone = "neutral" | "green" | "amber" | "red" | "blue" | "violet";
type Labelled = { label: string; tone: Tone };

// ------------------------------------------------------------ orders (axis 1)

export const ORDER_STATUS: Record<OrderStatusId, Labelled & { hint: string }> = {
  pending: { label: "Soumise", tone: "amber", hint: "Commande passée, en attente de confirmation" },
  confirmed: { label: "Confirmée", tone: "blue", hint: "Confirmée avec le client" },
  packed: { label: "Préparée", tone: "violet", hint: "Prête à remettre au transporteur" },
  shipped: { label: "Remise au transporteur", tone: "blue", hint: "Colis pris en charge par le transporteur" },
  in_transit: { label: "En transit", tone: "blue", hint: "Colis en cours d’acheminement" },
  out_for_delivery: { label: "En cours de livraison", tone: "blue", hint: "Colis en route vers le client" },
  delivered: { label: "Livrée", tone: "green", hint: "Livrée au client ; le versement du transporteur est suivi séparément" },
  return_in_progress: { label: "Retour en cours", tone: "amber", hint: "Colis en retour vers l’expéditeur (RTO)" },
  returned: { label: "Retournée", tone: "red", hint: "Colis revenu ; stock réintégré" },
  cancelled: { label: "Annulée", tone: "neutral", hint: "Annulée avant expédition ; stock réintégré" },
};
export const ORDER_STATUSES = Object.keys(ORDER_STATUS) as OrderStatusId[];

/** Verb used on the action button that moves an order INTO this status. */
export const TRANSITION_VERB: Record<OrderStatusId, string> = {
  pending: "Rouvrir",
  confirmed: "Confirmer",
  packed: "Marquer préparée",
  shipped: "Expédier",
  in_transit: "Marquer en transit",
  out_for_delivery: "Mettre en livraison",
  delivered: "Marquer livrée",
  return_in_progress: "Signaler un retour",
  returned: "Marquer retournée",
  cancelled: "Annuler la commande",
};

/** Customer-side payment flag (cash handed to the courier). Not used by finance. */
export const PAYMENT_STATUS: Record<string, Labelled> = {
  unpaid: { label: "Non payée", tone: "neutral" },
  paid: { label: "Payée", tone: "green" },
  refunded: { label: "Remboursée", tone: "red" },
};

export const ISSUE_REASON: Record<IssueReason, Labelled> = {
  unreachable: { label: "Client injoignable", tone: "amber" },
  cancelled_by_customer: { label: "Annulée par le client", tone: "red" },
  wrong_address: { label: "Commune erronée", tone: "amber" },
  unknown: { label: "Non précisée", tone: "neutral" },
};

// ------------------------------------------------------------ settlement (axis 3)

export const SETTLEMENT_STATUS: Record<SettlementStatus, Labelled & { hint: string }> = {
  not_applicable: { label: "Sans objet", tone: "neutral", hint: "Commande non livrée : aucun versement attendu" },
  awaiting_transfer: { label: "En attente de versement", tone: "amber", hint: "Livrée ; aucun versement affecté pour l’instant" },
  partially_settled: { label: "Versement partiel", tone: "blue", hint: "Une partie du montant attendu a été affectée" },
  settled: { label: "Versé", tone: "green", hint: "Montant attendu entièrement affecté" },
  discrepancy: { label: "Écart à vérifier", tone: "red", hint: "Montant affecté supérieur au montant attendu" },
};

// ------------------------------------------------------------ courier

export const COURIER_PROVIDER: Record<string, string> = { zr_express: "ZR Express" };

export const MAPPING_RESULT: Record<MappingResult, Labelled> = {
  applied: { label: "Statut appliqué", tone: "green" },
  no_change: { label: "Sans changement", tone: "neutral" },
  unmapped: { label: "Statut transporteur non mappé", tone: "amber" },
  blocked_transition: { label: "Changement de statut refusé", tone: "red" },
  stale: { label: "Événement plus ancien ignoré", tone: "neutral" },
  unknown_value: { label: "Valeur inconnue du catalogue", tone: "red" },
};

export const VERIFICATION_STATUS: Record<VerificationStatus, Labelled> = {
  pending_verification: { label: "À vérifier", tone: "amber" },
  verified: { label: "Vérifié", tone: "green" },
};

export const EVIDENCE_TYPE: Record<EvidenceType, string> = {
  zr_contract: "Contrat ZR Express",
  zr_statement: "Relevé de versement ZR Express",
  zr_invoice: "Facture ZR Express",
  zr_api: "Données API ZR Express",
  zr_csv_export: "Export CSV ZR Express",
  other: "Autre justificatif",
};

export const COURIER_CHARGE_TYPE: Record<CourierChargeType, string> = {
  delivery: "Frais de livraison",
  return_rto: "Frais de retour (RTO)",
  cod_commission: "Commission sur encaissement",
  labeling: "Étiquetage",
  storage: "Stockage",
  other: "Autre frais",
};

export const CHARGE_SETTLEMENT: Record<string, string> = {
  deducted_from_transfer: "Déduit du versement",
  invoiced: "Facturé séparément",
  paid_directly: "Payé directement",
};

export const TRANSFER_KIND: Record<string, string> = {
  regular: "Versement régulier",
  advance: "Retrait anticipé",
  scheduled: "Collecte programmée",
  unknown: "Non précisé",
};

export const TRANSFER_METHOD: Record<string, string> = { cash: "Espèces", bank: "Virement", other: "Autre" };

export const DATA_SOURCE: Record<string, string> = { manual: "Saisie manuelle", csv_import: "Import de fichier", api: "API" };

export const COST_TYPE: Record<CostType, string> = {
  product: "Coût d’achat",
  packaging: "Emballage",
  handling: "Préparation",
  other: "Autre coût",
};

/** Basis of any financial figure — always displayed next to the amount. */
export const BASIS: Record<string, Labelled> = {
  actual: { label: "Réel", tone: "green" },
  expected: { label: "Estimé", tone: "blue" },
  expected_unverified: { label: "Estimation non vérifiée", tone: "amber" },
  missing: { label: "Manquant", tone: "red" },
};
