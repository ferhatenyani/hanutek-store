import type { Tone } from "./labels-fr";

// Order / payment / settlement / courier labels live in labels-fr.ts (single source).
export { ORDER_STATUS, ORDER_STATUSES, TRANSITION_VERB, PAYMENT_STATUS, type Tone } from "./labels-fr";

export const PRODUCT_STATUS: Record<string, { label: string; tone: Tone }> = {
  active: { label: "Actif", tone: "green" },
  draft: { label: "Brouillon", tone: "neutral" },
  archived: { label: "Archivé", tone: "amber" },
};

export const ROLE: Record<string, { label: string; tone: Tone }> = {
  customer: { label: "Client", tone: "neutral" },
  staff: { label: "Équipe", tone: "blue" },
  admin: { label: "Administrateur", tone: "violet" },
};

export const MOVEMENT_REASON: Record<string, { label: string; tone: Tone }> = {
  order: { label: "Commande", tone: "neutral" },
  cancel: { label: "Annulation", tone: "amber" },
  return: { label: "Retour", tone: "red" },
  adjustment: { label: "Ajustement", tone: "blue" },
  restock: { label: "Réassort", tone: "green" },
};

export const PERMISSION_LABEL: Record<string, string> = {
  "catalog:read": "Consulter le catalogue",
  "catalog:write": "Modifier produits et catégories",
  "inventory:write": "Ajuster le stock",
  "orders:read": "Consulter commandes et statistiques",
  "orders:write": "Traiter les commandes",
  "customers:read": "Consulter les clients",
  "customers:write": "Désactiver des clients, fermer leurs sessions",
  "promotions:write": "Gérer les codes promo",
  "reviews:moderate": "Modérer les avis",
  "media:write": "Téléverser des images produits",
  "audit:read": "Consulter le journal d’audit",
  "users:manage_roles": "Modifier les rôles",
  "settings:manage": "Transporteurs et outils système",
  "marketing:read": "Consulter les performances publicitaires",
  "marketing:write": "Configurer l’intégration Meta",
  "finance:read": "Consulter coûts, versements et rentabilité",
  "finance:write": "Saisir coûts, taux de change et versements",
  "integrations:manage": "Gérer les identifiants des intégrations et le mappage des statuts",
  "automation:manage": "Gérer les règles d’automatisation",
};

const ACTION_LABEL: Record<string, string> = {
  "order.status": "Statut de commande modifié",
  "order.update": "Commande modifiée",
  "order.bulk_status": "Statuts de commandes modifiés en masse",
  "product.create": "Produit créé",
  "product.update": "Produit modifié",
  "product.archive": "Produit archivé",
  "product.bulk_update": "Produits modifiés en masse",
  "product.image.add": "Image produit ajoutée",
  "product.image.remove": "Image produit supprimée",
  "product.image.reorder": "Images produit réordonnées",
  "category.create": "Catégorie créée",
  "category.update": "Catégorie modifiée",
  "category.delete": "Catégorie supprimée",
  "inventory.adjust": "Stock ajusté",
  "inventory.bulk_adjust": "Stock ajusté en masse",
  "promotion.create": "Code promo créé",
  "promotion.update": "Code promo modifié",
  "promotion.delete": "Code promo supprimé",
  "review.moderate": "Avis modéré",
  "review.bulk_moderate": "Avis modérés en masse",
  "customer.update": "Client modifié",
  "customer.sessions_revoked": "Sessions du client fermées",
  "customer.revoke_sessions": "Sessions du client fermées",
  "ops.clear_rate_limits": "Compteurs de limitation effacés",
  "ops.purge_guest_carts": "Paniers invités purgés",
  "user.role": "Rôle modifié",
  "carrier.create": "Transporteur ajouté",
  "carrier.update": "Transporteur modifié",
  "carrier.delete": "Transporteur supprimé",
  "system.purge_carts": "Paniers abandonnés purgés",
  "newsletter.export": "Abonnés exportés",
  "integration.credentials_set": "Identifiants d’intégration enregistrés",
  "integration.credentials_revoked": "Identifiants d’intégration supprimés",
  "integration.settings": "Paramètres d’intégration modifiés",
  "courier.catalog_imported": "Catalogue de statuts transporteur importé",
  "courier.mapping_version": "Mappage des statuts transporteur modifié",
  "ad_account.create": "Compte publicitaire ajouté",
  "ad_account.currency": "Devise du compte publicitaire modifiée",
  "fx_rate.create": "Taux de change ajouté",
  "fx_rate.correct": "Taux de change corrigé",
  "product_cost.create": "Coût produit enregistré",
  "order_cost.override": "Coût de commande corrigé",
  "courier_fee.create": "Tarif transporteur enregistré",
  "courier_charge.create": "Frais transporteur enregistré",
  "courier_charge.void": "Frais transporteur annulé",
  "transfer.create": "Versement enregistré",
  "transfer.allocate": "Versement affecté à une commande",
  "transfer.allocation_reverse": "Affectation de versement annulée",
  "settlement.close": "Versement de commande clôturé",
  "settlement_import.create": "Fichier de versements importé",
  "courier_field.interpret": "Interprétation d’un champ transporteur enregistrée",
  "pack.create": "Pack créé",
  "pack.update": "Pack modifié",
  "pack.archive": "Pack archivé",
  "pack.bulk_update": "Packs modifiés en masse",
  "expense.create": "Dépense enregistrée",
  "expense.void": "Dépense annulée",
  "finance.profit_run": "Bénéfice net calculé",
  "intelligence.run": "Analyse d’intelligence lancée",
  "intelligence.settings": "Réglages de l’analyse modifiés",
  "recommendation.status": "Statut d’une recommandation modifié",
  "automation.settings": "Réglages d’automatisation modifiés",
  "automation.override": "Publicité exclue de l’automatisation",
  "automation.override_removed": "Exclusion d’automatisation retirée",
};

/** "product.bulk_update" → "Produits modifiés en masse" (falls back to a readable form of the key) */
export function actionLabel(action: string) {
  if (ACTION_LABEL[action]) return ACTION_LABEL[action];
  const s = action.replace(/[._]/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}
