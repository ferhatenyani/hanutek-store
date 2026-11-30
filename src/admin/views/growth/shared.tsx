"use client";

import { useState, type ReactNode } from "react";
import { AlertTriangle, CircleAlert, Info, RefreshCw } from "lucide-react";
import { cn } from "@/lib/utils";
import { ApiError, adminApi, errorMessage, invalidate, useApi } from "../../lib/client";
import { ago, fmtDateTime } from "../../lib/format";
import { BASIS } from "../../lib/labels-fr";
import { Badge, Button, Card, Skeleton } from "../../ui/core";
import { DatePicker } from "../../ui/date-picker";
import { Segmented, useToast } from "../../ui/overlay";

/* ------------------------------------------------------------------ types (mirror of the API payloads) */

export interface FreshnessRow {
  provider: string;
  scope: string;
  lastSuccessAt: string | null;
  lastStatus: string;
  ageHours: number | null;
  stale: boolean;
}

export interface FinanceFigure {
  amount: number;
  basis: "actual" | "expected" | "expected_unverified" | "missing" | "mixed";
  missingCount?: number;
}

export interface FinanceIssue {
  code: string;
  severity: "blocking" | "warning" | "info";
  message: string;
  count: number;
  examples: string[];
}

export interface TraceStep {
  label: string;
  formula: string;
  values: Record<string, number | string | null>;
  result: number | string | null;
}

export interface BreakdownRow {
  key: string;
  name: string | null;
  submitted: number;
  delivered: number;
  rto: number;
  open: number;
  revenue: number;
  costs: number;
  contribution: number;
  incompleteOrders: number;
  spendDzd: number;
  spendIncomplete: boolean;
  metaPurchases: number;
  [k: string]: unknown;
}

export interface FinanceResult {
  engineVersion: string;
  period: { from: string; to: string; timezone: string };
  asOf: string;
  complete: boolean;
  counts: { submitted: number; confirmed: number; shipped: number; delivered: number; rto: number; cancelled: number; open: number };
  maturity: { openShipped: number; openShare: number; youngestOrderAgeDays: number; mature: boolean };
  revenue: { submittedValue: number; deliveredRevenue: number; cashReceived: number; awaitingTransfer: number; courierRetainedShipping: number };
  costs: Record<"product" | "packaging" | "handling" | "other" | "courierCharges" | "rtoFees" | "transferShortfall", FinanceFigure>;
  contribution: { amount: number; margin: number | null; perDeliveredOrder: number | null; incompleteOrders: number };
  adSpend: { dzd: number | null; knownDzd: number; complete: boolean; byCurrency: Record<string, string>; missingLines: number };
  rates: { confirmation: number | null; cancellation: number | null; delivery: number | null; rto: number | null };
  cpa: { submitted: number | null; delivered: number | null };
  breakEven: { cpaPerSubmitted: number | null; cpaPerDelivered: number | null; roasBackend: number | null; roasMeta: number | null };
  metaReported: { purchases: number; purchaseValueDzd: number | null; roas: number | null };
  netProfit: { contribution: number; adSpend: number; expenses: number; amount: number; complete: boolean } | null;
  breakdowns: { byProduct: BreakdownRow[]; byCampaign: BreakdownRow[]; byAdset: BreakdownRow[]; byAd: BreakdownRow[]; byDay: BreakdownRow[] };
  issues: FinanceIssue[];
  trace: TraceStep[];
}

/* ------------------------------------------------------------------ period */

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const shift = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return ymd(d);
};

export interface Period {
  from: string;
  to: string;
}

export const PRESETS: { value: string; label: string; range: () => Period }[] = [
  { value: "7", label: "7 jours", range: () => ({ from: shift(-6), to: shift(0) }) },
  { value: "14", label: "14 jours", range: () => ({ from: shift(-13), to: shift(0) }) },
  { value: "30", label: "30 jours", range: () => ({ from: shift(-29), to: shift(0) }) },
  { value: "90", label: "90 jours", range: () => ({ from: shift(-89), to: shift(0) }) },
];

export function usePeriod(initial = "30") {
  const [preset, setPreset] = useState<string>(initial);
  const [custom, setCustom] = useState<Period>(() => PRESETS.find((p) => p.value === initial)!.range());
  const period = preset === "custom" ? custom : PRESETS.find((p) => p.value === preset)!.range();
  return { period, preset, setPreset, custom, setCustom };
}

export function PeriodBar({ state, children }: { state: ReturnType<typeof usePeriod>; children?: ReactNode }) {
  const { preset, setPreset, custom, setCustom } = state;
  return (
    <div className="mb-5 flex flex-wrap items-end gap-3">
      <Segmented ariaLabel="Période" value={preset} onChange={(v) => setPreset(v)} options={[...PRESETS.map((p) => ({ value: p.value, label: p.label })), { value: "custom", label: "Personnalisée" }]} />
      {preset === "custom" && (
        <div className="flex items-center gap-2">
          <div className="w-40">
            <DatePicker value={custom.from} onChange={(from) => setCustom({ ...custom, from, to: custom.to < from ? from : custom.to })} />
          </div>
          <span className="text-xs text-ad-muted">au</span>
          <div className="w-40">
            <DatePicker value={custom.to} min={custom.from} onChange={(to) => setCustom({ ...custom, to })} />
          </div>
        </div>
      )}
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ small pieces */

export function BasisBadge({ basis }: { basis: FinanceFigure["basis"] }) {
  const b = basis === "mixed" ? { label: "Réel et estimé", tone: "blue" as const } : BASIS[basis];
  return <Badge tone={b.tone}>{b.label}</Badge>;
}

/** KPI tile. `note` explains the definition; `badge` shows Réel / Estimé / Manquant etc. */
export function Stat({ label, value, note, badge, tone, className }: { label: string; value: ReactNode; note?: ReactNode; badge?: ReactNode; tone?: "default" | "warn" | "bad"; className?: string }) {
  return (
    <div className={cn("rounded-lg border border-ad-border bg-ad-panel p-4 shadow-ad", className)}>
      <div className="flex items-start justify-between gap-2">
        <p className="text-xs font-medium text-ad-muted">{label}</p>
        {badge}
      </div>
      <p className={cn("tnum mt-1.5 text-xl font-semibold tracking-tight", tone === "warn" && "text-ad-amber", tone === "bad" && "text-ad-red")}>{value}</p>
      {note && <p className="mt-1 text-xs leading-snug text-ad-faint">{note}</p>}
    </div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="mb-5 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{children}</div>;
}

export function StatsSkeleton({ n = 4 }: { n?: number }) {
  return (
    <StatGrid>
      {Array.from({ length: n }).map((_, i) => (
        <Skeleton key={i} className="h-[92px] w-full rounded-lg" />
      ))}
    </StatGrid>
  );
}

const SEV = {
  blocking: { tone: "red" as const, label: "Bloquant", icon: CircleAlert },
  warning: { tone: "amber" as const, label: "À vérifier", icon: AlertTriangle },
  info: { tone: "blue" as const, label: "Information", icon: Info },
};

/** Every incomplete figure is listed here with the orders / lines concerned. */
export function IssueList({ issues, title = "Données incomplètes ou à vérifier" }: { issues: FinanceIssue[]; title?: string }) {
  if (!issues.length) return null;
  return (
    <Card className="mb-5">
      <h2 className="mb-3 text-sm font-semibold">{title}</h2>
      <ul className="space-y-2.5">
        {issues.map((i) => {
          const s = SEV[i.severity];
          const Icon = s.icon;
          return (
            <li key={i.code} className="flex gap-2.5 text-[13px]">
              <Icon size={15} className={cn("mt-0.5 shrink-0", i.severity === "blocking" ? "text-ad-red" : i.severity === "warning" ? "text-ad-amber" : "text-ad-muted")} />
              <span className="min-w-0">
                <span className="mr-2 inline-block align-middle">
                  <Badge tone={s.tone}>{s.label}</Badge>
                </span>
                {i.message} <span className="text-ad-muted">({i.count})</span>
                {i.examples.length > 0 && <span className="mt-0.5 block break-words text-xs text-ad-faint">Exemples : {i.examples.join(", ")}</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

const PROVIDER: Record<string, string> = { meta: "Meta", zr_express: "ZR Express" };
const SCOPE: Record<string, string> = {
  accounts: "Comptes publicitaires",
  entities: "Campagnes, ensembles et publicités",
  insights: "Performances quotidiennes",
  breakdowns: "Répartitions d’audience",
  catalog: "Catalogue des statuts",
  parcels: "Colis",
  payments: "Paiements",
};
export const providerLabel = (p: string) => PROVIDER[p] ?? p;
export const scopeLabel = (s: string) => SCOPE[s] ?? s;
const RUN_STATUS: Record<string, string> = { succeeded: "réussie", failed: "en échec", running: "en cours", partial: "partielle", skipped: "ignorée" };
export const runStatusLabel = (s: string) => RUN_STATUS[s] ?? s;

/** Freshness of Meta / ZR data. Stale or never-synchronised sources are flagged, never hidden. */
export function FreshnessStrip({ providers, onlyIfStale }: { providers?: string[]; onlyIfStale?: boolean }) {
  const q = useApi<{ freshness: FreshnessRow[] }>("/admin/marketing/sync-runs");
  if (q.loading) return <Skeleton className="mb-5 h-12 w-full rounded-lg" />;
  const rows = (q.data?.freshness ?? []).filter((r) => !providers || providers.includes(r.provider));
  if (q.error) return null;
  if (!rows.length) {
    if (onlyIfStale) return null;
    return (
      <div className="mb-5 flex items-center gap-2 rounded-lg border border-ad-border bg-ad-subtle px-3.5 py-2.5 text-[13px] text-ad-muted">
        <Info size={15} className="shrink-0" /> Aucune synchronisation n’a encore eu lieu pour {providers?.map(providerLabel).join(" ni ") ?? "ces sources"}.
      </div>
    );
  }
  if (onlyIfStale && !rows.some((r) => r.stale)) return null;
  return (
    <div className="mb-5 flex flex-wrap gap-2" aria-label="Fraîcheur des données">
      {rows.map((r) => (
        <div key={`${r.provider}:${r.scope}`} className={cn("flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs", r.stale || r.lastStatus === "failed" ? "border-ad-amber/40 bg-ad-amber-soft" : "border-ad-border bg-ad-panel")}>
          <span className="font-medium">
            {providerLabel(r.provider)} · {scopeLabel(r.scope)}
          </span>
          <span className="text-ad-muted" title={fmtDateTime(r.lastSuccessAt)}>
            {r.lastSuccessAt ? `à jour ${ago(r.lastSuccessAt)}` : "jamais synchronisé"}
          </span>
          {r.lastStatus === "failed" && <Badge tone="red">Dernière tentative en échec</Badge>}
          {r.stale && r.lastSuccessAt && <Badge tone="amber">Données anciennes</Badge>}
        </div>
      ))}
    </div>
  );
}

/** POST helper with the French error toast. */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const run = async <T,>(id: string, fn: () => Promise<T>, opts?: { ok?: string | ((r: T) => string); fail?: string; invalidates?: string[] }) => {
    setBusy(id);
    try {
      const r = await fn();
      if (opts?.invalidates?.length) invalidate(...opts.invalidates);
      if (opts?.ok) toast.success(typeof opts.ok === "function" ? opts.ok(r) : opts.ok);
      return r;
    } catch (err) {
      toast.error(opts?.fail ?? "Action impossible", errorMessage(err));
      return undefined;
    } finally {
      setBusy(null);
    }
  };
  return { busy, run };
}

export function SyncButton({ scope = "all", label = "Synchroniser maintenant", invalidates = ["/admin/marketing"] }: { scope?: "all" | "insights" | "entities" | "accounts"; label?: string; invalidates?: string[] }) {
  const { busy, run } = useAction();
  return (
    <Button
      size="sm"
      loading={busy === "sync"}
      onClick={() =>
        void run("sync", () => adminApi("/admin/marketing/sync", { method: "POST", body: { scope } }), {
          ok: "Synchronisation Meta terminée",
          fail: "Synchronisation impossible",
          invalidates: [...invalidates, "/admin/finance", "/admin/intelligence"],
        })
      }
    >
      <RefreshCw size={14} /> {label}
    </Button>
  );
}

export const isNotConfigured = (err: unknown) => err instanceof ApiError && err.code === "NOT_CONFIGURED";

export const fmtRatio = (v: number | null | undefined, digits = 2) => (v === null || v === undefined ? "—" : v.toFixed(digits).replace(".", ","));
