"use client";

import { useState } from "react";
import { BadgeCheck, Calculator, Landmark, Plus, ShieldCheck } from "lucide-react";
import { ApiError, adminApi, errorMessage, frenchFields, invalidate, useApi } from "../../lib/client";
import { TrendChart } from "../../ui/charts";
import { dzd, dzdCompact, fmtDay, fmtDate, fmtDateTime, num, pct } from "../../lib/format";
import { TRANSFER_KIND, TRANSFER_METHOD, SETTLEMENT_STATUS, VERIFICATION_STATUS } from "../../lib/labels-fr";
import { DataTable, type Column } from "../../data/table";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Field, Input, Mono, PageHeader, Skeleton } from "../../ui/core";
import { DatePicker } from "../../ui/date-picker";
import { Dialog, Drawer, Segmented, Select, Tabs, useToast } from "../../ui/overlay";
import { useSession } from "../../shell/session";
import { BasisBadge, FreshnessStrip, IssueList, PeriodBar, Stat, StatGrid, StatsSkeleton, fmtRatio, usePeriod, useAction, type BreakdownRow, type FinanceResult, type Period } from "./shared";

type Tab = "summary" | "transfers" | "profit";

export function FinancePage() {
  const { can } = useSession();
  const [tab, setTab] = useState<Tab>("summary");
  return (
    <>
      <PageHeader title="Rentabilité" description="Chiffres issus de vos commandes réelles : livrées, retournées et versées par le transporteur. Chaque montant indique s’il est réel, estimé ou manquant." />
      <FreshnessStrip providers={["meta", "zr_express"]} />
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-5"
        tabs={[
          { value: "summary", label: "Synthèse" },
          { value: "transfers", label: "Versements du transporteur" },
          { value: "profit", label: "Bénéfice net" },
        ]}
      />
      {tab === "summary" && <Summary />}
      {tab === "transfers" && <Transfers writable={can("finance:write")} />}
      {tab === "profit" && <ProfitRuns writable={can("finance:write")} />}
    </>
  );
}

/* ------------------------------------------------------------------ summary */

const COST_LABEL: Record<string, string> = {
  product: "Coût d’achat (figé à la confirmation)",
  packaging: "Emballage",
  handling: "Préparation",
  other: "Autres coûts de commande",
  courierCharges: "Frais transporteur enregistrés",
  rtoFees: "Frais de retour (RTO)",
  transferShortfall: "Écarts de versement",
};

export function useFinance(period: Period) {
  return useApi<FinanceResult>(`/admin/finance/summary?from=${period.from}&to=${period.to}`);
}

function Summary() {
  const state = usePeriod("30");
  const q = useFinance(state.period);
  const r = q.data;
  const [dim, setDim] = useState<"byCampaign" | "byAdset" | "byAd" | "byProduct">("byCampaign");
  if (q.error && !r) return <ErrorState error={q.error} onRetry={q.reload} />;
  return (
    <>
      <PeriodBar state={state} />
      {!r ? (
        <StatsSkeleton n={8} />
      ) : (
        <>
          {!r.complete && (
            <div className="mb-5 rounded-lg border border-ad-red/30 bg-ad-red-soft px-4 py-3 text-[13px] text-ad-red" role="status">
              <strong>Résultats incomplets.</strong> Certaines données manquent (voir la liste plus bas) : les montants concernés sont exclus et non remplacés par zéro.
            </div>
          )}
          <p className="mb-3 text-xs text-ad-muted">
            Commandes passées du {fmtDate(r.period.from)} au {fmtDate(r.period.to)} (fuseau {r.period.timezone}). Données lues le {fmtDateTime(r.asOf)}.
          </p>
          <h2 className="mb-2 text-sm font-semibold">Cycle des commandes</h2>
          <StatGrid>
            <Stat label="Commandes soumises" value={num(r.counts.submitted)} note={`Confirmées ${num(r.counts.confirmed)} · expédiées ${num(r.counts.shipped)} · en cours ${num(r.counts.open)}`} />
            <Stat label="Livrées" value={num(r.counts.delivered)} note={`Retours (RTO) ${num(r.counts.rto)} · annulées ${num(r.counts.cancelled)}`} />
            <Stat label="Taux de livraison" value={r.rates.delivery === null ? "—" : pct(r.rates.delivery)} note="Livrées ÷ (livrées + retours)" badge={<Badge tone={r.maturity.mature ? "green" : "amber"}>{r.maturity.mature ? "Cohorte mature" : "Provisoire"}</Badge>} />
            <Stat label="Taux de retour (RTO)" value={r.rates.rto === null ? "—" : pct(r.rates.rto)} note="Un retour peut avoir plusieurs causes : le refus du client n’est pas distinguable." />
          </StatGrid>
          {!r.maturity.mature && r.counts.shipped > 0 && (
            <p className="-mt-2 mb-5 text-xs text-ad-amber">
              {num(r.maturity.openShipped)} colis encore en cours ({pct(r.maturity.openShare)} des expédiées) · commande la plus récente : {r.maturity.youngestOrderAgeDays} j. Les taux peuvent encore évoluer.
            </p>
          )}

          <h2 className="mb-2 text-sm font-semibold">Argent</h2>
          <StatGrid>
            <Stat label="Valeur soumise" value={dzd(r.revenue.submittedValue)} note="Pipeline : non comptée en chiffre d’affaires." />
            <Stat label="Chiffre d’affaires livré" value={dzd(r.revenue.deliveredRevenue)} badge={<BasisBadge basis="actual" />} note="Produits livrés, hors frais de livraison client." />
            <Stat label="Versé par le transporteur" value={dzd(r.revenue.cashReceived)} note="Somme des affectations de versements." />
            <Stat label="En attente de versement" value={dzd(r.revenue.awaitingTransfer)} tone={r.revenue.awaitingTransfer > 0 ? "warn" : "default"} note={`Frais de livraison client conservés par le transporteur : ${dzd(r.revenue.courierRetainedShipping)} (ni revenu, ni coût).`} />
          </StatGrid>

          <h2 className="mb-2 text-sm font-semibold">Publicité et seuils de rentabilité</h2>
          <StatGrid>
            <Stat
              label="Dépenses publicitaires (DA)"
              value={r.adSpend.dzd === null ? "Incomplet" : dzd(r.adSpend.dzd)}
              tone={r.adSpend.dzd === null ? "bad" : "default"}
              badge={r.adSpend.dzd === null ? <BasisBadge basis="missing" /> : <BasisBadge basis="expected" />}
              note={r.adSpend.dzd === null ? `Taux de change manquant sur ${r.adSpend.missingLines} ligne(s). Partiel connu : ${dzd(r.adSpend.knownDzd)}.` : "Converties avec les taux que vous avez saisis."}
            />
            <Stat label="Coût par commande soumise" value={dzd(r.cpa.submitted)} note="Dépenses ÷ commandes soumises" />
            <Stat label="Coût par commande livrée" value={dzd(r.cpa.delivered)} note="Dépenses ÷ commandes livrées" />
            <Stat label="Seuil de rentabilité (CPA)" value={dzd(r.breakEven.cpaPerSubmitted)} note={r.breakEven.cpaPerSubmitted === null ? "Indéterminé tant que des coûts manquent." : `Par commande livrée : ${dzd(r.breakEven.cpaPerDelivered)} · ROAS requis ${fmtRatio(r.breakEven.roasBackend)}`} tone={r.breakEven.cpaPerSubmitted !== null && r.cpa.submitted !== null && r.cpa.submitted > r.breakEven.cpaPerSubmitted ? "bad" : "default"} />
          </StatGrid>

          <div className="mb-5 grid gap-5 xl:grid-cols-2">
            <Card padded={false}>
              <div className="px-4 pt-4 sm:px-5">
                <CardHeader title="Coûts et marge" description="Marge sur coûts variables, avant dépenses publicitaires." />
              </div>
              <ul className="divide-y divide-ad-border text-[13px]">
                {(Object.keys(r.costs) as (keyof typeof r.costs)[]).map((k) => (
                  <li key={k} className="flex items-center justify-between gap-3 px-4 py-2.5 sm:px-5">
                    <span className="min-w-0">
                      {COST_LABEL[k]}
                      {r.costs[k].missingCount ? <span className="ml-2 text-xs text-ad-red">{r.costs[k].missingCount} commande(s) sans valeur</span> : null}
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      <span className="tnum">{dzd(r.costs[k].amount)}</span>
                      <BasisBadge basis={r.costs[k].basis} />
                    </span>
                  </li>
                ))}
                <li className="flex items-center justify-between gap-3 bg-ad-subtle px-4 py-3 font-medium sm:px-5">
                  <span>Marge sur coûts variables</span>
                  <span className="tnum">
                    {dzd(r.contribution.amount)}
                    {r.contribution.margin !== null && <span className="ml-2 text-xs font-normal text-ad-muted">{pct(r.contribution.margin)}</span>}
                  </span>
                </li>
              </ul>
              {r.contribution.incompleteOrders > 0 && <p className="px-4 pb-3 pt-2 text-xs text-ad-red sm:px-5">{r.contribution.incompleteOrders} commande(s) exclue(s) de la marge faute de coûts connus.</p>}
            </Card>
            <Card>
              <CardHeader title="Écart avec Meta" description="Les achats Meta correspondent à des commandes soumises attribuées par la plateforme." />
              <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
                <div>
                  <dt className="text-xs text-ad-muted">Achats attribués par Meta</dt>
                  <dd className="tnum font-medium">{num(r.metaReported.purchases)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ad-muted">Commandes soumises (réelles)</dt>
                  <dd className="tnum font-medium">{num(r.counts.submitted)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ad-muted">ROAS Meta</dt>
                  <dd className="tnum font-medium">{fmtRatio(r.metaReported.roas)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-ad-muted">ROAS Meta requis pour l’équilibre</dt>
                  <dd className="tnum font-medium">{fmtRatio(r.breakEven.roasMeta)}</dd>
                </div>
              </dl>
              <p className="mt-4 text-xs text-ad-faint">Le bénéfice net n’est calculé que sur demande, dans l’onglet « Bénéfice net ».</p>
            </Card>
          </div>

          <IssueList issues={r.issues} />

          {r.breakdowns.byDay.length > 1 && (
            <Card className="mb-5">
              <CardHeader title="Chiffre d’affaires livré par jour de commande" description="Rattaché au jour où la commande a été passée ; les commandes encore en cours n’y figurent pas encore." />
              <TrendChart label="Chiffre d’affaires livré par jour de commande" data={r.breakdowns.byDay.map((d) => ({ x: d.key, y: d.revenue, extra: `${num(d.submitted)} soumises · ${num(d.delivered)} livrées` }))} formatY={dzdCompact} formatX={fmtDay} />
            </Card>
          )}

          <Card padded={false}>
            <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5">
              <CardHeader className="mb-0" title="Résultats par entité" description="Commandes réelles attribuées à l’origine (paramètres d’URL de la commande)." />
              <Segmented
                ariaLabel="Regroupement"
                value={dim}
                onChange={setDim}
                options={[
                  { value: "byCampaign", label: "Campagnes" },
                  { value: "byAdset", label: "Ensembles" },
                  { value: "byAd", label: "Publicités" },
                  { value: "byProduct", label: "Produits" },
                ]}
              />
            </div>
            <div className="mt-3">
              <DataTable label="Résultats par entité" rows={r.breakdowns[dim]} rowId={(x) => x.key} columns={breakdownColumns(dim !== "byProduct")} empty={<EmptyState title="Aucune donnée" description="Aucune commande ni dépense sur cette période." />} />
            </div>
          </Card>
        </>
      )}
    </>
  );
}

function breakdownColumns(withSpend: boolean): Column<BreakdownRow>[] {
  const cols: Column<BreakdownRow>[] = [
    { id: "name", header: "Nom", primary: true, cell: (x) => <span className="block max-w-[320px] truncate font-medium">{x.name ?? x.key}</span> },
    { id: "submitted", header: "Soumises", align: "end", mobile: true, cell: (x) => num(x.submitted) },
    { id: "delivered", header: "Livrées", align: "end", mobile: true, cell: (x) => num(x.delivered) },
    { id: "rto", header: "Retours", align: "end", cell: (x) => num(x.rto) },
    { id: "revenue", header: "CA livré", align: "end", cell: (x) => dzd(x.revenue) },
    { id: "contribution", header: "Marge", align: "end", cell: (x) => <span className={x.incompleteOrders ? "text-ad-amber" : undefined}>{dzd(x.contribution)}{x.incompleteOrders ? ` *` : ""}</span> },
  ];
  if (withSpend) {
    cols.splice(1, 0, { id: "spend", header: "Dépenses (DA)", align: "end", mobile: true, cell: (x) => (x.spendIncomplete ? <Badge tone="red">Incomplet</Badge> : dzd(x.spendDzd)) });
  }
  return cols;
}

/* ------------------------------------------------------------------ transfers */

interface Transfer {
  id: string;
  transferDate: string;
  amount: number;
  method: string;
  kind: string;
  externalRef: string | null;
  source: string;
  verificationStatus: "pending_verification" | "verified";
  allocated: number;
  unallocated: number;
}
interface Awaiting {
  number: string;
  deliveredAt: string | null;
  productAmount: number;
  trackingNumber: string | null;
  settlementStatus: keyof typeof SETTLEMENT_STATUS;
  ageDays: number | null;
}

function Transfers({ writable }: { writable: boolean }) {
  const transfers = useApi<{ items: Transfer[] }>("/admin/finance/transfers");
  const awaiting = useApi<{ items: Awaiting[] }>("/admin/finance/awaiting-transfer");
  const [recording, setRecording] = useState(false);
  const [alloc, setAlloc] = useState<Transfer | null>(null);
  const unallocated = (transfers.data?.items ?? []).reduce((a, t) => a + t.unallocated, 0);
  const waiting = awaiting.data?.items ?? [];

  const tCols: Column<Transfer>[] = [
    { id: "date", header: "Date", primary: true, cell: (t) => <span className="font-medium">{fmtDate(t.transferDate)}</span> },
    { id: "amount", header: "Montant reçu", align: "end", mobile: true, cell: (t) => dzd(t.amount) },
    { id: "allocated", header: "Affecté", align: "end", cell: (t) => dzd(t.allocated) },
    { id: "unalloc", header: "Non affecté", align: "end", mobile: true, cell: (t) => (t.unallocated > 0 ? <span className="text-ad-amber">{dzd(t.unallocated)}</span> : dzd(0)) },
    { id: "kind", header: "Type", cell: (t) => (TRANSFER_KIND as Record<string, string>)[t.kind] ?? t.kind },
    { id: "method", header: "Mode", cell: (t) => (TRANSFER_METHOD as Record<string, string>)[t.method] ?? t.method },
    { id: "ref", header: "Référence", cell: (t) => (t.externalRef ? <Mono>{t.externalRef}</Mono> : <span className="text-ad-faint">—</span>) },
    { id: "ver", header: "Vérification", cell: (t) => <Badge tone={VERIFICATION_STATUS[t.verificationStatus].tone}>{VERIFICATION_STATUS[t.verificationStatus].label}</Badge> },
  ];
  const aCols: Column<Awaiting>[] = [
    { id: "number", header: "Commande", primary: true, cell: (o) => <Mono className="font-medium">{o.number}</Mono> },
    { id: "delivered", header: "Livrée le", cell: (o) => fmtDate(o.deliveredAt) },
    { id: "age", header: "Ancienneté", align: "end", mobile: true, cell: (o) => (o.ageDays === null ? "—" : `${o.ageDays} j`) },
    { id: "amount", header: "Montant attendu", align: "end", mobile: true, cell: (o) => dzd(o.productAmount) },
    { id: "tracking", header: "Suivi", cell: (o) => (o.trackingNumber ? <Mono>{o.trackingNumber}</Mono> : <span className="text-ad-faint">—</span>) },
    { id: "status", header: "Statut", cell: (o) => <Badge tone={SETTLEMENT_STATUS[o.settlementStatus].tone}>{SETTLEMENT_STATUS[o.settlementStatus].label}</Badge> },
  ];

  return (
    <>
      <StatGrid>
        <Stat label="Livrées en attente de versement" value={num(waiting.length)} note="Aucun délai fixe n’est supposé : il dépend de la destination." tone={waiting.length ? "warn" : "default"} />
        <Stat label="Montant attendu en attente" value={dzd(waiting.reduce((a, o) => a + o.productAmount, 0))} note="Produits livrés, hors frais de livraison client." />
        <Stat label="Versements non affectés" value={dzd(unallocated)} note="Reçus mais pas encore rattachés à des commandes (ex. retrait anticipé)." tone={unallocated > 0 ? "warn" : "default"} />
        <Stat label="Livrée ≠ versée" value="Suivi séparé" note="« Livrée », « encaissé » ou « recouvert » côté transporteur ne valent jamais versement : seul un versement affecté compte." />
      </StatGrid>

      <Card padded={false} className="mb-5">
        <div className="px-4 pt-4 sm:px-5">
          <CardHeader
            title="Versements reçus"
            description="Argent réellement reçu du transporteur. Affectez chaque versement aux commandes livrées."
            actions={
              writable && (
                <Button size="sm" onClick={() => setRecording(true)}>
                  <Plus size={14} /> Enregistrer un versement
                </Button>
              )
            }
          />
        </div>
        <DataTable
          label="Versements"
          rows={transfers.data?.items}
          rowId={(t) => t.id}
          columns={tCols}
          loading={transfers.loading}
          error={transfers.error}
          onRetry={transfers.reload}
          onRowClick={writable ? (t) => setAlloc(t) : undefined}
          empty={<EmptyState icon={<Landmark size={18} />} title="Aucun versement enregistré" description="Enregistrez les sommes reçues du transporteur pour suivre ce qui a été réellement versé." />}
        />
      </Card>

      <Card padded={false}>
        <div className="px-4 pt-4 sm:px-5">
          <CardHeader title="Commandes livrées en attente de versement" description="Triées de la plus ancienne à la plus récente." />
        </div>
        <DataTable label="En attente de versement" rows={awaiting.data?.items} rowId={(o) => o.number} columns={aCols} loading={awaiting.loading} error={awaiting.error} onRetry={awaiting.reload} rowHref={(o) => `/admin/orders/${o.number}`} empty={<EmptyState title="Rien en attente" description="Toutes les commandes livrées sont versées." />} />
      </Card>

      {recording && <TransferDrawer onClose={() => setRecording(false)} />}
      {alloc && <AllocateDrawer transfer={alloc} onClose={() => setAlloc(null)} />}
    </>
  );
}

function TransferDrawer({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ transferDate: today, amount: "", method: "cash", kind: "unknown", externalRef: "", note: "", verificationStatus: "pending_verification", evidenceRef: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const save = async () => {
    setPending(true);
    setErrors({});
    try {
      await adminApi("/admin/finance/transfers", {
        method: "POST",
        body: { transferDate: f.transferDate, amount: Number(f.amount), method: f.method, kind: f.kind, externalRef: f.externalRef.trim() || null, note: f.note.trim() || null, verificationStatus: f.verificationStatus, evidenceRef: f.evidenceRef.trim() || null, evidenceType: f.evidenceRef.trim() ? "zr_statement" : null },
      });
      invalidate("/admin/finance");
      toast.success("Versement enregistré");
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.fields) setErrors(frenchFields(err.fields));
      toast.error("Enregistrement impossible", errorMessage(err));
      setPending(false);
    }
  };
  return (
    <Drawer
      open
      onClose={onClose}
      title="Enregistrer un versement"
      description="Somme réellement reçue du transporteur (espèces ou virement)."
      footer={
        <>
          <Button onClick={onClose}>Annuler</Button>
          <Button variant="primary" loading={pending} onClick={save}>
            Enregistrer
          </Button>
        </>
      }
    >
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date du versement" htmlFor="tr-date" error={errors.transferDate}>
            <DatePicker id="tr-date" value={f.transferDate} onChange={(transferDate) => setF({ ...f, transferDate })} invalid={Boolean(errors.transferDate)} />
          </Field>
          <Field label="Montant reçu (DA)" htmlFor="tr-amount" error={errors.amount}>
            <Input id="tr-amount" inputMode="numeric" value={f.amount} invalid={Boolean(errors.amount)} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/\D/g, "").slice(0, 9) })} data-autofocus />
          </Field>
          <Field label="Mode" htmlFor="tr-method">
            <Select id="tr-method" value={f.method} onChange={(method) => setF({ ...f, method })} options={Object.entries(TRANSFER_METHOD).map(([value, label]) => ({ value, label }))} />
          </Field>
          <Field label="Type" htmlFor="tr-kind">
            <Select id="tr-kind" value={f.kind} onChange={(kind) => setF({ ...f, kind })} options={Object.entries(TRANSFER_KIND).map(([value, label]) => ({ value, label }))} />
          </Field>
        </div>
        <Field label="Référence du transporteur" optional htmlFor="tr-ref" error={errors.externalRef}>
          <Input id="tr-ref" value={f.externalRef} maxLength={120} onChange={(e) => setF({ ...f, externalRef: e.target.value })} />
        </Field>
        <Field label="Justificatif (relevé, reçu…)" optional htmlFor="tr-ev" hint="Référence du document qui prouve ce versement.">
          <Input id="tr-ev" value={f.evidenceRef} maxLength={200} onChange={(e) => setF({ ...f, evidenceRef: e.target.value })} />
        </Field>
        <Field label="Vérification" htmlFor="tr-ver">
          <Select id="tr-ver" value={f.verificationStatus} onChange={(verificationStatus) => setF({ ...f, verificationStatus })} options={Object.entries(VERIFICATION_STATUS).map(([value, v]) => ({ value, label: v.label }))} />
        </Field>
        <Field label="Note" optional htmlFor="tr-note">
          <Input id="tr-note" value={f.note} maxLength={300} onChange={(e) => setF({ ...f, note: e.target.value })} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Drawer>
  );
}

interface TransferDetail {
  amount: number;
  allocated: number;
  remaining?: number;
  unallocated?: number;
  allocations: { id: string; orderNumber: string | null; amount: number; reversesId: string | null; allocatedBy: string; createdAt: string }[];
}

function AllocateDrawer({ transfer, onClose }: { transfer: Transfer; onClose: () => void }) {
  const detail = useApi<TransferDetail>(`/admin/finance/transfers/${transfer.id}`);
  const awaiting = useApi<{ items: Awaiting[] }>("/admin/finance/awaiting-transfer");
  const { busy, run } = useAction();
  const [order, setOrder] = useState("");
  const [amount, setAmount] = useState("");
  const remaining = detail.data ? (detail.data.remaining ?? detail.data.unallocated ?? transfer.unallocated) : transfer.unallocated;
  const reversed = new Set((detail.data?.allocations ?? []).map((a) => a.reversesId).filter(Boolean));
  const add = () =>
    run(
      "alloc",
      () => adminApi(`/admin/finance/transfers/${transfer.id}/allocations`, { method: "POST", body: { orderNumber: order, amount: Number(amount) } }),
      { ok: "Affectation enregistrée", fail: "Affectation impossible", invalidates: ["/admin/finance"] },
    ).then((r) => {
      if (r) {
        setAmount("");
        setOrder("");
      }
    });
  return (
    <Drawer open onClose={onClose} title={`Versement du ${fmtDate(transfer.transferDate)}`} description={`${dzd(transfer.amount)} reçus · ${dzd(remaining)} non affectés`}>
      <div className="space-y-5">
        <div className="rounded-lg border border-ad-border p-3.5">
          <h3 className="mb-3 text-[13px] font-semibold">Affecter à une commande livrée</h3>
          <div className="space-y-3">
            <Field label="Commande" htmlFor="al-order">
              <Select
                id="al-order"
                value={order}
                onChange={(v) => {
                  setOrder(v);
                  const o = awaiting.data?.items.find((x) => x.number === v);
                  if (o) setAmount(String(Math.min(o.productAmount, remaining)));
                }}
                placeholder="Choisir une commande"
                options={(awaiting.data?.items ?? []).map((o) => ({ value: o.number, label: `${o.number} · ${dzd(o.productAmount)}${o.ageDays !== null ? ` · ${o.ageDays} j` : ""}` }))}
              />
            </Field>
            <Field label="Montant (DA)" htmlFor="al-amount" hint="Jamais supérieur au montant non affecté du versement.">
              <Input id="al-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, "").slice(0, 9))} />
            </Field>
            <Button variant="primary" size="sm" loading={busy === "alloc"} disabled={!order || !amount || remaining <= 0} onClick={() => void add()}>
              Affecter
            </Button>
          </div>
        </div>
        <div>
          <h3 className="mb-2 text-[13px] font-semibold">Affectations</h3>
          {detail.loading ? (
            <Skeleton className="h-16 w-full" />
          ) : (detail.data?.allocations ?? []).length === 0 ? (
            <p className="text-[13px] text-ad-muted">Aucune affectation pour l’instant.</p>
          ) : (
            <ul className="divide-y divide-ad-border rounded-lg border border-ad-border text-[13px]">
              {detail.data!.allocations.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-3 px-3.5 py-2.5">
                  <span>
                    <Mono className="font-medium">{a.orderNumber ?? "—"}</Mono>
                    <span className="ml-2 text-xs text-ad-muted">{fmtDateTime(a.createdAt)}</span>
                    {a.reversesId && <Badge tone="neutral" className="ml-2">Annulation</Badge>}
                    {reversed.has(a.id) && <Badge tone="neutral" className="ml-2">Annulée</Badge>}
                  </span>
                  <span className="flex items-center gap-2">
                    <span className={a.amount < 0 ? "tnum text-ad-red" : "tnum"}>{dzd(a.amount)}</span>
                    {a.amount > 0 && !reversed.has(a.id) && (
                      <Button
                        size="xs"
                        variant="ghost"
                        loading={busy === a.id}
                        onClick={() => void run(a.id, () => adminApi(`/admin/finance/allocations/${a.id}/reverse`, { method: "POST", body: { note: "Annulation depuis la console" } }), { ok: "Affectation annulée", fail: "Annulation impossible", invalidates: ["/admin/finance"] })}
                      >
                        Annuler
                      </Button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-ad-faint">Une affectation n’est jamais modifiée : l’annuler ajoute une ligne négative.</p>
        </div>
      </div>
    </Drawer>
  );
}

/* ------------------------------------------------------------------ profit runs */

interface ProfitRunRow {
  id: string;
  periodFrom: string;
  periodTo: string;
  engineVersion: string;
  inputsHash: string;
  complete: boolean;
  createdAt: string;
  netProfit: number | null;
}

function ProfitRuns({ writable }: { writable: boolean }) {
  const state = usePeriod("30");
  const runs = useApi<{ items: ProfitRunRow[] }>("/admin/finance/profit-runs");
  const { busy, run } = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const compute = async () => {
    const r = await run("compute", () => adminApi<{ run: { id: string } }>("/admin/finance/profit-runs", { method: "POST", body: state.period }), { ok: "Bénéfice net calculé", fail: "Calcul impossible", invalidates: ["/admin/finance/profit-runs"] });
    if (r) setOpen(r.run.id);
  };
  const cols: Column<ProfitRunRow>[] = [
    { id: "period", header: "Période", primary: true, cell: (x) => <span className="font-medium">{fmtDate(x.periodFrom)} → {fmtDate(x.periodTo)}</span> },
    { id: "net", header: "Bénéfice net", align: "end", mobile: true, cell: (x) => (x.netProfit === null ? "—" : <span className={x.netProfit < 0 ? "text-ad-red" : undefined}>{dzd(x.netProfit)}</span>) },
    { id: "complete", header: "Complétude", mobile: true, cell: (x) => (x.complete ? <Badge tone="green">Complet</Badge> : <Badge tone="red">Incomplet</Badge>) },
    { id: "at", header: "Calculé le", cell: (x) => fmtDateTime(x.createdAt) },
    { id: "engine", header: "Version du moteur", cell: (x) => <Mono className="text-ad-muted">{x.engineVersion}</Mono> },
  ];
  return (
    <>
      <Card className="mb-5">
        <CardHeader title="Calculer le bénéfice net" description="Le bénéfice net n’apparaît jamais automatiquement. Il est calculé sur la période choisie à partir de données figées, puis conservé tel quel : il ne change plus même si les données évoluent." />
        <PeriodBar state={state}>
          {writable && (
            <Button variant="primary" loading={busy === "compute"} onClick={() => void compute()}>
              <Calculator size={15} /> Calculer le bénéfice net
            </Button>
          )}
        </PeriodBar>
      </Card>
      <Card padded={false}>
        <div className="px-4 pt-4 sm:px-5">
          <CardHeader title="Calculs enregistrés" description="Chaque calcul est reproductible : version du moteur et empreinte des données conservées." />
        </div>
        <DataTable label="Calculs de bénéfice net" rows={runs.data?.items} rowId={(x) => x.id} columns={cols} loading={runs.loading} error={runs.error} onRetry={runs.reload} onRowClick={(x) => setOpen(x.id)} empty={<EmptyState icon={<Calculator size={18} />} title="Aucun calcul pour le moment" description="Choisissez une période puis lancez « Calculer le bénéfice net »." />} />
      </Card>
      {open && <ProfitRunDialog id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

function ProfitRunDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const q = useApi<{ run: { id: string; periodFrom: string; periodTo: string; inputsHash: string; engineVersion: string; createdAt: string; complete: boolean; result: FinanceResult } }>(`/admin/finance/profit-runs/${id}`);
  const { busy, run } = useAction();
  const [verdict, setVerdict] = useState<{ reproducible: boolean | null; reason?: string } | null>(null);
  const r = q.data?.run;
  const res = r?.result;
  return (
    <Dialog open onClose={onClose} title="Détail du bénéfice net" description={r ? `${fmtDate(r.periodFrom)} → ${fmtDate(r.periodTo)} · calculé le ${fmtDateTime(r.createdAt)}` : undefined} size="lg">
      {!res ? (
        q.error ? <ErrorState error={q.error} onRetry={q.reload} /> : <Skeleton className="h-40 w-full" />
      ) : (
        <div className="space-y-4">
          {res.netProfit && (
            <div className="rounded-lg border border-ad-border bg-ad-subtle p-4">
              <p className="text-xs text-ad-muted">Bénéfice net</p>
              <p className={`tnum text-2xl font-semibold ${res.netProfit.amount < 0 ? "text-ad-red" : ""}`}>{dzd(res.netProfit.amount)}</p>
              <p className="mt-1 text-xs text-ad-muted">
                Marge {dzd(res.netProfit.contribution)} − publicité {dzd(res.netProfit.adSpend)} − autres dépenses {dzd(res.netProfit.expenses)}
              </p>
              {!res.netProfit.complete && <p className="mt-2 text-xs text-ad-red">Résultat incomplet : des données manquaient au moment du calcul.</p>}
            </div>
          )}
          <IssueList issues={res.issues} />
          <div>
            <h3 className="mb-2 text-[13px] font-semibold">Trace du calcul</h3>
            <ol className="space-y-2">
              {res.trace.map((s, i) => (
                <li key={i} className="rounded-lg border border-ad-border p-3 text-[13px]">
                  <div className="flex items-start justify-between gap-3">
                    <span className="font-medium">{s.label}</span>
                    <span className="tnum shrink-0 font-medium">{s.result === null ? "—" : typeof s.result === "number" ? (Math.abs(s.result) < 100 && !Number.isInteger(s.result) ? fmtRatio(s.result, 3) : num(Math.round(s.result))) : s.result}</span>
                  </div>
                  <p className="mt-1 text-xs text-ad-muted">{s.formula}</p>
                  {Object.keys(s.values).length > 0 && (
                    <p className="mt-1 break-words text-xs text-ad-faint">
                      {Object.entries(s.values)
                        .map(([k, v]) => `${k} : ${v === null ? "—" : typeof v === "number" ? num(v) : v}`)
                        .join(" · ")}
                    </p>
                  )}
                </li>
              ))}
            </ol>
          </div>
          <div className="flex flex-wrap items-center gap-3 border-t border-ad-border pt-3 text-xs text-ad-muted">
            <span>
              Moteur <Mono>{r!.engineVersion}</Mono> · empreinte des données <Mono>{r!.inputsHash.slice(0, 16)}…</Mono>
            </span>
            <Button
              size="xs"
              loading={busy === "verify"}
              onClick={async () => {
                const v = await run("verify", () => adminApi<{ reproducible: boolean | null; reason?: string }>(`/admin/finance/profit-runs/${id}/verify`, { method: "POST" }), { fail: "Vérification impossible" });
                if (v) setVerdict(v);
              }}
            >
              <ShieldCheck size={13} /> Vérifier la reproductibilité
            </Button>
            {verdict &&
              (verdict.reproducible === true ? (
                <Badge tone="green">
                  <BadgeCheck size={12} /> Résultat identique
                </Badge>
              ) : verdict.reproducible === false ? (
                <Badge tone="red">Résultat différent</Badge>
              ) : (
                <Badge tone="amber">Version du moteur différente : non comparable</Badge>
              ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}
