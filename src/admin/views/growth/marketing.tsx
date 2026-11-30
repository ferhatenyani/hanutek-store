"use client";

import { useState } from "react";
import Link from "next/link";
import { Megaphone, Settings2 } from "lucide-react";
import { useApi, withQuery } from "../../lib/client";
import { fmtDateTime, moneyIn, num, pct } from "../../lib/format";
import { DataTable, type Column } from "../../data/table";
import { Badge, Card, CardHeader, EmptyState, LinkButton, PageHeader } from "../../ui/core";
import { Segmented } from "../../ui/overlay";
import { useSession } from "../../shell/session";
import { FreshnessStrip, PeriodBar, Stat, StatGrid, StatsSkeleton, SyncButton, fmtRatio, usePeriod } from "./shared";

type Level = "campaign" | "adset" | "ad";

interface InsightRow {
  key: string | null;
  name: string | null;
  adAccountId: string;
  metaAccountId: string;
  currency: string;
  attributionSetting: string | null;
  days: number;
  spendAcct: string;
  impressions: number;
  clicks: number;
  linkClicks: number;
  landingPageViews: number;
  addToCart: number;
  initiateCheckout: number;
  purchases: number;
  purchaseValueAcct: string;
  syncedAt: string | null;
  ctr: number | null;
  cpm: number | null;
  cpc: number | null;
  cpaMeta: number | null;
  roasMeta: number | null;
}

const LEVELS: { value: Level; label: string }[] = [
  { value: "campaign", label: "Campagnes" },
  { value: "adset", label: "Ensembles de publicités" },
  { value: "ad", label: "Publicités" },
];

export function MarketingPage() {
  const { can } = useSession();
  const state = usePeriod("30");
  const [level, setLevel] = useState<Level>("campaign");
  const { from, to } = state.period;
  const q = useApi<{ items: InsightRow[]; level: Level }>(withQuery("/admin/marketing/insights", { level, from, to }));
  const accounts = useApi<{ items: { id: string; name: string; configuredCurrency: string | null }[] }>(can("finance:read") ? "/admin/finance/ad-accounts" : null);
  const rows = q.data?.items;

  // Totals only across rows of the same currency: amounts in different currencies are never added.
  const currencies = [...new Set((rows ?? []).map((r) => r.currency))];
  const single = currencies.length === 1 ? currencies[0] : null;
  const sum = (f: (r: InsightRow) => number) => (rows ?? []).reduce((a, r) => a + f(r), 0);
  const spend = sum((r) => Number(r.spendAcct));
  const value = sum((r) => Number(r.purchaseValueAcct));
  const purchases = sum((r) => r.purchases);
  const impressions = sum((r) => r.impressions);
  const clicks = sum((r) => r.clicks);
  const noAccount = accounts.data && accounts.data.items.length === 0;
  const attribution = [...new Set((rows ?? []).map((r) => r.attributionSetting).filter(Boolean))];

  const columns: Column<InsightRow>[] = [
    {
      id: "name",
      header: LEVELS.find((l) => l.value === level)!.label.replace(/s$/, ""),
      primary: true,
      cell: (r) => (
        <span className="min-w-0">
          <span className="block max-w-[320px] truncate font-medium">{r.name ?? r.key ?? "Sans nom"}</span>
          <span className="block text-xs text-ad-faint">
            {r.metaAccountId} · {r.days} j de données
          </span>
        </span>
      ),
    },
    { id: "spend", header: "Dépenses publicitaires", align: "end", mobile: true, cell: (r) => moneyIn(r.spendAcct, r.currency) },
    { id: "impr", header: "Impressions", align: "end", cell: (r) => num(r.impressions) },
    { id: "clicks", header: "Clics", align: "end", cell: (r) => num(r.clicks) },
    { id: "ctr", header: "CTR", align: "end", cell: (r) => (r.ctr === null ? "—" : pct(r.ctr, 2)) },
    { id: "cpm", header: "CPM", align: "end", defaultHidden: true, cell: (r) => (r.cpm === null ? "—" : moneyIn(r.cpm, r.currency)) },
    { id: "cpc", header: "CPC", align: "end", defaultHidden: true, cell: (r) => (r.cpc === null ? "—" : moneyIn(r.cpc, r.currency)) },
    { id: "purchases", header: "Achats attribués par Meta", align: "end", mobile: true, cell: (r) => num(r.purchases) },
    { id: "cpa", header: "Coût par achat Meta", align: "end", cell: (r) => (r.cpaMeta === null ? "—" : moneyIn(r.cpaMeta, r.currency)) },
    { id: "roas", header: "ROAS Meta", align: "end", cell: (r) => fmtRatio(r.roasMeta) },
  ];

  return (
    <>
      <PageHeader
        title="Publicité Meta"
        description="Performances telles que déclarées par Meta. Ce ne sont pas des commandes réelles : la rentabilité se calcule dans « Rentabilité »."
        actions={can("marketing:write") ? <SyncButton /> : undefined}
      />
      <FreshnessStrip providers={["meta"]} />

      {noAccount && (
        <Card className="mb-5">
          <EmptyState
            icon={<Megaphone size={18} />}
            title="Aucun compte publicitaire enregistré"
            description="Ajoutez le jeton Meta et enregistrez votre compte publicitaire dans Intégrations ; configurez ensuite sa devise et ses taux de change."
            action={
              can("integrations:manage") ? (
                <LinkButton href="/admin/integrations" variant="primary" size="sm">
                  <Settings2 size={14} /> Ouvrir les intégrations
                </LinkButton>
              ) : undefined
            }
          />
        </Card>
      )}

      <PeriodBar state={state} />

      {q.loading ? (
        <StatsSkeleton />
      ) : (
        <StatGrid>
          <Stat
            label="Dépenses publicitaires"
            value={single ? moneyIn(spend, single) : currencies.length ? "Devises multiples" : "—"}
            badge={<Badge tone="blue">Attribué par Meta</Badge>}
            note={currencies.length > 1 ? `Comptes en ${currencies.join(", ")} : aucun total n’est additionné entre devises.` : single ? `En ${single}, devise du compte (non convertie).` : undefined}
          />
          <Stat label="Achats attribués par Meta" value={num(purchases)} badge={<Badge tone="blue">Attribué par Meta</Badge>} note="Un « achat » Meta correspond à une commande soumise, pas à une commande livrée." />
          <Stat label="Coût par achat Meta" value={single && purchases > 0 ? moneyIn(spend / purchases, single) : "—"} note="Dépenses ÷ achats attribués. Voir « Rentabilité » pour le coût par commande réelle." />
          <Stat label="ROAS Meta" value={single && spend > 0 ? fmtRatio(value / spend) : "—"} note={`CTR global ${impressions > 0 ? pct(clicks / impressions, 2) : "—"}. Valeur d’achat déclarée par Meta.`} />
        </StatGrid>
      )}

      {attribution.length > 0 && (
        <p className="mb-3 text-xs text-ad-muted">
          Fenêtre d’attribution : {attribution.join(", ")}. Les derniers jours peuvent encore être révisés par Meta.{" "}
          {rows && rows.some((r) => r.syncedAt) && <>Dernière mise à jour : {fmtDateTime(rows.map((r) => r.syncedAt).filter(Boolean).sort().at(-1))}.</>}
        </p>
      )}

      <Card padded={false}>
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 pt-4 sm:px-5">
          <CardHeader className="mb-0" title="Détail par niveau" description="Chaque ligne est exprimée dans la devise de son compte publicitaire." />
          <Segmented ariaLabel="Niveau" value={level} onChange={setLevel} options={LEVELS} />
        </div>
        <div className="mt-3">
          <DataTable
            label="Performances Meta"
            rows={rows}
            rowId={(r) => `${r.adAccountId}:${r.key}`}
            columns={columns}
            loading={q.loading}
            error={q.error}
            onRetry={q.reload}
            stale={q.stale}
            empty={
              <EmptyState
                icon={<Megaphone size={18} />}
                title="Aucune donnée Meta sur cette période"
                description={
                  <>
                    Lancez une synchronisation ou élargissez la période. Si Meta n’est pas connecté, voyez{" "}
                    <Link href="/admin/integrations" className="underline">
                      Intégrations
                    </Link>
                    .
                  </>
                }
              />
            }
          />
        </div>
      </Card>
    </>
  );
}
