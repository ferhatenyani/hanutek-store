"use client";

import { useApi } from "../../lib/client";
import { dzd, fmtDateTime } from "../../lib/format";
import { COURIER_CHARGE_TYPE, ISSUE_REASON, SETTLEMENT_STATUS } from "../../lib/labels-fr";
import type { OrderDetail } from "../../lib/types";
import { Badge, Card, CardHeader, Mono, Skeleton } from "../../ui/core";
import { useSession } from "../../shell/session";
import { BasisBadge } from "./shared";

/**
 * Courier state exactly as ZR sent it (official label + raw value), next to our
 * internal status. Never merged: the internal status is ours, the courier state is theirs.
 */
export function CourierStateCard({ order }: { order: OrderDetail }) {
  const c = order.courier;
  if (!c.stateName && !c.issueReason && !c.failedDeliveryAttempts) {
    if (!order.trackingNumber) return null;
    return (
      <Card>
        <CardHeader title="Statut du transporteur" />
        <p className="text-[13px] text-ad-muted">Aucun statut ZR Express reçu pour ce numéro de suivi. Les identifiants ZR Express sont-ils configurés ? (Intégrations)</p>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader title="Statut du transporteur" description={c.updatedAt ? `Reçu le ${fmtDateTime(c.updatedAt)}` : undefined} />
      <dl className="space-y-2.5 text-[13px]">
        {c.stateName && (
          <div>
            <dt className="text-xs text-ad-muted">Statut officiel ZR Express</dt>
            <dd className="font-medium">{c.stateLabel ?? c.stateName}</dd>
            <dd className="text-xs text-ad-faint">
              Valeur brute : <Mono>{c.stateName}</Mono>
              {c.situationSlug && (
                <>
                  {" "}
                  · situation <Mono>{c.situationSlug}</Mono>
                </>
              )}
            </dd>
          </div>
        )}
        {c.issueReason && (
          <div>
            <dt className="text-xs text-ad-muted">Motif (issu d’une situation ZR)</dt>
            <dd>
              <Badge tone={ISSUE_REASON[c.issueReason].tone}>{ISSUE_REASON[c.issueReason].label}</Badge>
            </dd>
          </div>
        )}
        {c.failedDeliveryAttempts > 0 && (
          <div>
            <dt className="text-xs text-ad-muted">Tentatives de livraison échouées</dt>
            <dd className="tnum font-medium">{c.failedDeliveryAttempts}</dd>
          </div>
        )}
      </dl>
      <p className="mt-3 text-xs text-ad-faint">Le statut de commande peut différer : il ne change que selon les règles de correspondance que vous avez validées.</p>
    </Card>
  );
}

interface FinanceOrder {
  order: { settlementStatus: keyof typeof SETTLEMENT_STATUS; settlementClosedAt: string | null };
  money: {
    productAmount: number;
    customerShippingFee: number;
    courierCollectedExpected: number;
    courierRetainedShipping: number;
    deductions: { chargeId: string; chargeType: keyof typeof COURIER_CHARGE_TYPE; amount: number; verified: boolean }[];
    otherCharges: { chargeId: string; chargeType: keyof typeof COURIER_CHARGE_TYPE; amount: number; verified: boolean }[];
    rtoFee: { amount: number | null; basis: "actual" | "expected" | "expected_unverified" | "missing" };
    expectedTransfer: number | null;
    allocated: number;
    revenue: number;
    courierCosts: number;
    complete: boolean;
    missing: string[];
  };
  allocations: { id: string; amount: number; createdAt: string }[];
}

/** Courier money breakdown, settlement status and transfers for one order (finance:read only). */
export function OrderFinanceCard({ order }: { order: OrderDetail }) {
  const { can } = useSession();
  const q = useApi<FinanceOrder>(can("finance:read") ? `/admin/finance/orders/${order.number}` : null);
  if (!can("finance:read")) return null;
  if (order.status === "pending" || order.status === "confirmed" || order.status === "packed" || order.status === "cancelled") return null;
  if (!q.data) return q.error ? null : <Skeleton className="h-40 w-full rounded-lg" />;
  const { money: m, order: o } = q.data;
  const s = SETTLEMENT_STATUS[o.settlementStatus];
  const delivered = order.status === "delivered";
  const returned = order.status === "return_in_progress" || order.status === "returned";
  return (
    <Card>
      <CardHeader title="Argent et versement" description="« Livrée » ne signifie pas « versée » : le versement du transporteur est suivi séparément." />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Badge tone={s.tone}>{s.label}</Badge>
        <span className="text-xs text-ad-muted">{s.hint}</span>
      </div>
      <dl className="space-y-2 text-[13px]">
        <Line label="Montant produits" value={dzd(m.productAmount)} note={delivered ? "Chiffre d’affaires reconnu à la livraison" : "Reconnu seulement à la livraison"} />
        <Line label="Frais de livraison payés par le client" value={dzd(m.customerShippingFee)} note="Conservés par le transporteur : ni revenu ni coût" />
        {delivered && <Line label="Versement attendu" value={dzd(m.expectedTransfer)} note="Produits moins déductions réelles connues" />}
        {m.deductions.map((d) => (
          <Line key={d.chargeId} label={COURIER_CHARGE_TYPE[d.chargeType]} value={`− ${dzd(d.amount)}`} badge={<BasisBadge basis={d.verified ? "actual" : "expected_unverified"} />} />
        ))}
        {m.otherCharges.map((d) => (
          <Line key={d.chargeId} label={`${COURIER_CHARGE_TYPE[d.chargeType]} (hors versement)`} value={dzd(d.amount)} badge={<BasisBadge basis={d.verified ? "actual" : "expected_unverified"} />} />
        ))}
        {returned && <Line label="Frais de retour (RTO)" value={m.rtoFee.amount === null ? "Manquant" : dzd(m.rtoFee.amount)} badge={<BasisBadge basis={m.rtoFee.basis} />} />}
        <Line label="Versé et affecté" value={dzd(m.allocated)} strong />
      </dl>
      {m.missing.length > 0 && (
        <ul className="mt-3 list-disc space-y-0.5 pl-5 text-xs text-ad-red">
          {m.missing.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ul>
      )}
      {q.data.allocations.length > 0 && (
        <p className="mt-3 text-xs text-ad-faint">
          {q.data.allocations.length} affectation(s) de versement · dernière le {fmtDateTime(q.data.allocations[0].createdAt)}
        </p>
      )}
    </Card>
  );
}

function Line({ label, value, note, badge, strong }: { label: string; value: string; note?: string; badge?: React.ReactNode; strong?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-3">
      <dt className="min-w-0 text-ad-muted">
        {label}
        {note && <span className="block text-xs text-ad-faint">{note}</span>}
      </dt>
      <dd className={`flex shrink-0 items-center gap-2 ${strong ? "font-semibold" : "font-medium"}`}>
        <span className="tnum">{value}</span>
        {badge}
      </dd>
    </div>
  );
}
