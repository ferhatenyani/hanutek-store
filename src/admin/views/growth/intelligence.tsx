"use client";

import { useState } from "react";
import { Brain, Download, FileSpreadsheet, FileText, Lock, Play, ShieldCheck, SlidersHorizontal } from "lucide-react";
import { ApiError, adminApi, errorMessage, frenchFields, invalidate, useApi } from "../../lib/client";
import { downloadUrl, fmtDate, fmtDateTime, num } from "../../lib/format";
import { DataTable, type Column } from "../../data/table";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Field, Input, Mono, PageHeader, Skeleton, Switch } from "../../ui/core";
import { Drawer, Segmented, Tabs, useToast } from "../../ui/overlay";
import { useSession } from "../../shell/session";
import type { Tone } from "../../lib/labels-fr";
import { FreshnessStrip, PeriodBar, useAction, usePeriod } from "./shared";

type Tab = "recommendations" | "automation";

export function IntelligencePage() {
  const { can } = useSession();
  const [tab, setTab] = useState<Tab>("recommendations");
  return (
    <>
      <PageHeader
        title="Intelligence publicitaire"
        description="Analyses déterministes et explicables : mêmes données, mêmes résultats. Aucune IA, aucune action automatique sur Meta."
      />
      <FreshnessStrip providers={["meta", "zr_express"]} onlyIfStale />
      {can("automation:manage") && (
        <Tabs
          value={tab}
          onChange={setTab}
          className="mb-5"
          tabs={[
            { value: "recommendations", label: "Analyses et recommandations" },
            { value: "automation", label: "Automatisation (simulation)" },
          ]}
        />
      )}
      {tab === "recommendations" || !can("automation:manage") ? <Analyses writable={can("marketing:write")} /> : <Automation />}
    </>
  );
}

/* ------------------------------------------------------------------ labels */

const PRIORITY: Record<string, { label: string; tone: Tone }> = {
  high: { label: "Priorité haute", tone: "red" },
  medium: { label: "Priorité moyenne", tone: "amber" },
  low: { label: "Priorité basse", tone: "neutral" },
};
const CONFIDENCE: Record<string, { label: string; tone: Tone }> = {
  high: { label: "Fiabilité élevée", tone: "green" },
  medium: { label: "Fiabilité moyenne", tone: "blue" },
  low: { label: "Fiabilité faible", tone: "amber" },
  insufficient: { label: "Données insuffisantes", tone: "neutral" },
};
const FINDING: Record<string, { label: string; tone: Tone }> = {
  confirmed: { label: "Constat", tone: "green" },
  possible_explanation: { label: "Explication possible", tone: "violet" },
};
const LEVEL: Record<string, string> = { account: "Compte", campaign: "Campagne", adset: "Ensemble de publicités", ad: "Publicité", creative: "Création publicitaire", product: "Produit", order_cohort: "Cohorte de commandes" };
const REC_STATUS: Record<string, string> = { open: "Ouverte", acknowledged: "Prise en compte", dismissed: "Écartée", expired: "Expirée" };
const TYPE: Record<string, string> = {
  wait_for_data: "Attendre plus de données",
  consider_pause: "Envisager une pause",
  scaling_opportunity: "Opportunité de montée en charge",
  test_further: "Poursuivre le test",
  investigate_conversion: "Examiner la conversion",
  investigate_landing: "Examiner la page d’atterrissage",
  investigate_checkout: "Examiner le paiement",
  creative_fatigue: "Fatigue de la création",
  anomaly: "Anomalie",
  continue_monitoring: "Continuer la surveillance",
  review_cod: "Revoir le paiement à la livraison",
  attribution_divergence: "Écart d’attribution",
  data_stale: "Données anciennes",
  missing_fx: "Taux de change manquant",
  meta_not_configured: "Meta non configuré",
};

interface Run {
  id: string;
  periodFrom: string;
  periodTo: string;
  comparisonFrom: string | null;
  comparisonTo: string | null;
  engineVersion: string;
  settingsVersion: number | null;
  inputsHash: string;
  status: string;
  createdAt: string;
  durationMs: number | null;
}
interface Rec {
  id: string;
  entityLevel: string;
  entityId: string | null;
  type: string;
  priority: string;
  confidence: string;
  findingKind: string;
  status: string;
  title: string;
  reasoning: string;
  nextStep: string;
  limitations: string[];
  metrics: Record<string, number | string | null>;
  comparison: { current: string; previous: string } | null;
  calculation: { formula: string; values: Record<string, number | string | null> }[];
}

/* ------------------------------------------------------------------ analyses */

function Analyses({ writable }: { writable: boolean }) {
  const runs = useApi<{ items: Run[] }>("/admin/intelligence/runs");
  const [selected, setSelected] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const state = usePeriod("14");
  const { busy, run } = useAction();
  const latest = runs.data?.items[0]?.id;
  const current = selected ?? latest ?? null;

  const launch = async () => {
    const r = await run("run", () => adminApi<{ run: { id: string } }>("/admin/intelligence/runs", { method: "POST", body: state.period }), {
      ok: "Analyse terminée",
      fail: "Analyse impossible",
      invalidates: ["/admin/intelligence/runs"],
    });
    if (r?.run?.id) setSelected(r.run.id);
  };

  return (
    <>
      {writable && (
        <Card className="mb-5">
          <CardHeader
            title="Lancer une analyse"
            description="Les données de la période sont figées, analysées puis conservées. Les derniers jours (délai d’attribution) sont exclus des conclusions."
            actions={
              <Button size="sm" onClick={() => setSettingsOpen(true)}>
                <SlidersHorizontal size={14} /> Seuils et règles
              </Button>
            }
          />
          <PeriodBar state={state}>
            <Button variant="primary" loading={busy === "run"} onClick={() => void launch()}>
              <Play size={14} /> Analyser la période
            </Button>
          </PeriodBar>
        </Card>
      )}
      {!writable && (
        <div className="mb-3 flex justify-end">
          <Button size="sm" onClick={() => setSettingsOpen(true)}>
            <SlidersHorizontal size={14} /> Seuils et règles
          </Button>
        </div>
      )}

      {runs.error && !runs.data ? (
        <ErrorState error={runs.error} onRetry={runs.reload} />
      ) : runs.loading ? (
        <Skeleton className="h-40 w-full" />
      ) : !runs.data?.items.length ? (
        <Card>
          <EmptyState icon={<Brain size={18} />} title="Aucune analyse pour le moment" description="Synchronisez Meta et vos transporteurs, puis lancez une analyse. Sans données suffisantes, elle vous dira d’attendre plutôt que de conclure." />
        </Card>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <span className="text-xs text-ad-muted">Analyse affichée :</span>
            <Segmented
              ariaLabel="Analyse"
              value={current ?? ""}
              onChange={setSelected}
              options={runs.data.items.slice(0, 4).map((r) => ({ value: r.id, label: `${fmtDate(r.periodFrom)} → ${fmtDate(r.periodTo)}` }))}
            />
          </div>
          {current && <RunView id={current} writable={writable} />}
        </>
      )}
      {settingsOpen && <SettingsDrawer writable={writable} onClose={() => setSettingsOpen(false)} />}
    </>
  );
}

function RunView({ id, writable }: { id: string; writable: boolean }) {
  const q = useApi<{ run: Run & { freshness: Record<string, unknown> }; recommendations: Rec[] }>(`/admin/intelligence/runs/${id}`);
  const { busy, run } = useAction();
  const [verdict, setVerdict] = useState<{ reproducible: boolean | null } | null>(null);
  const [filter, setFilter] = useState<"open" | "all">("open");
  const [openId, setOpenId] = useState<string | null>(null);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const { run: r, recommendations } = q.data;
  const order: Record<string, number> = { high: 0, medium: 1, low: 2 };
  const recs = recommendations
    .filter((x) => filter === "all" || x.status === "open")
    .sort((a, b) => (a.entityLevel === "account" ? 0 : 1) - (b.entityLevel === "account" ? 0 : 1) || (order[a.priority] ?? 9) - (order[b.priority] ?? 9));
  const setStatus = (rec: Rec, status: string) =>
    run(rec.id, () => adminApi(`/admin/intelligence/recommendations/${rec.id}`, { method: "PATCH", body: { status } }), {
      ok: status === "dismissed" ? "Recommandation écartée" : status === "acknowledged" ? "Recommandation prise en compte" : "Recommandation rouverte",
      fail: "Mise à jour impossible",
      invalidates: [`/admin/intelligence/runs/${id}`],
    });

  return (
    <>
      <Card className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 text-[13px]">
            <p className="font-medium">
              Période {fmtDate(r.periodFrom)} → {fmtDate(r.periodTo)}
              {r.comparisonFrom && <span className="font-normal text-ad-muted"> · comparée à {fmtDate(r.comparisonFrom)} → {fmtDate(r.comparisonTo)}</span>}
            </p>
            <p className="mt-1 text-xs text-ad-muted">
              Analyse du {fmtDateTime(r.createdAt)} · moteur <Mono>{r.engineVersion}</Mono> · règles v{r.settingsVersion ?? "par défaut"} · empreinte <Mono>{r.inputsHash.slice(0, 12)}…</Mono>
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="xs" onClick={() => downloadUrl(`/api/v1/admin/intelligence/runs/${id}/export?format=md`)}>
              <FileText size={13} /> Rapport (Markdown)
            </Button>
            <Button size="xs" onClick={() => downloadUrl(`/api/v1/admin/intelligence/runs/${id}/export?format=xlsx`)}>
              <FileSpreadsheet size={13} /> Classeur Excel
            </Button>
            <Button
              size="xs"
              loading={busy === "verify"}
              onClick={async () => {
                const v = await run("verify", () => adminApi<{ reproducible: boolean | null }>(`/admin/intelligence/runs/${id}/verify`, { method: "POST" }), { fail: "Vérification impossible" });
                if (v) setVerdict(v);
              }}
            >
              <ShieldCheck size={13} /> Vérifier
            </Button>
            {verdict && (verdict.reproducible === true ? <Badge tone="green">Résultat identique</Badge> : verdict.reproducible === false ? <Badge tone="red">Résultat différent</Badge> : <Badge tone="amber">Version du moteur différente</Badge>)}
          </div>
        </div>
      </Card>

      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-sm font-semibold">
          Recommandations <span className="font-normal text-ad-muted">({recs.length})</span>
        </h2>
        <Segmented
          ariaLabel="Filtre"
          value={filter}
          onChange={setFilter}
          options={[
            { value: "open", label: "Ouvertes" },
            { value: "all", label: "Toutes" },
          ]}
        />
      </div>
      <p className="mb-3 text-xs text-ad-muted">Un « constat » est étayé par les chiffres. Une « explication possible » n’est qu’une hypothèse : la cause n’est jamais affirmée. Aucune recommandation n’est appliquée automatiquement.</p>

      {recs.length === 0 ? (
        <Card>
          <EmptyState title="Aucune recommandation ouverte" description="Rien à signaler sur cette analyse, ou toutes les recommandations ont été traitées." />
        </Card>
      ) : (
        <ul className="space-y-3">
          {recs.map((rec) => {
            const expanded = openId === rec.id;
            const name = (rec.metrics.entityName as string | null | undefined) ?? rec.entityId;
            return (
              <li key={rec.id} className="rounded-lg border border-ad-border bg-ad-panel p-4 shadow-ad">
                <div className="mb-2 flex flex-wrap items-center gap-1.5">
                  <Badge tone={PRIORITY[rec.priority]?.tone}>{PRIORITY[rec.priority]?.label ?? rec.priority}</Badge>
                  <Badge tone={CONFIDENCE[rec.confidence]?.tone}>{CONFIDENCE[rec.confidence]?.label ?? rec.confidence}</Badge>
                  <Badge tone={FINDING[rec.findingKind]?.tone}>{FINDING[rec.findingKind]?.label ?? rec.findingKind}</Badge>
                  <Badge>{TYPE[rec.type] ?? rec.type}</Badge>
                  {rec.status !== "open" && <Badge tone="neutral">{REC_STATUS[rec.status] ?? rec.status}</Badge>}
                </div>
                <h3 className="text-[14px] font-semibold">{rec.title}</h3>
                <p className="mt-0.5 text-xs text-ad-muted">
                  {LEVEL[rec.entityLevel] ?? rec.entityLevel}
                  {name ? ` · ${name}` : ""}
                </p>
                <p className="mt-2 text-[13px] leading-relaxed">{rec.reasoning}</p>
                <p className="mt-2 rounded-md bg-ad-subtle px-3 py-2 text-[13px]">
                  <span className="font-medium">Prochaine étape : </span>
                  {rec.nextStep}
                </p>
                {rec.limitations.length > 0 && (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-xs text-ad-muted">
                    {rec.limitations.map((l, i) => (
                      <li key={i}>{l}</li>
                    ))}
                  </ul>
                )}
                {expanded && (
                  <div className="mt-3 space-y-2 border-t border-ad-border pt-3 text-xs">
                    {rec.comparison && (
                      <p className="text-ad-muted">
                        Période : {rec.comparison.current} · comparée à {rec.comparison.previous}
                      </p>
                    )}
                    <div>
                      <p className="mb-1 font-medium text-ad-fg">Indicateurs</p>
                      <p className="break-words text-ad-muted">
                        {Object.entries(rec.metrics)
                          .filter(([k]) => k !== "entityName")
                          .map(([k, v]) => `${k} : ${v === null ? "—" : typeof v === "number" ? num(Math.round(v * 1000) / 1000) : v}`)
                          .join(" · ") || "—"}
                      </p>
                    </div>
                    <div>
                      <p className="mb-1 font-medium text-ad-fg">Calcul</p>
                      <ul className="space-y-1">
                        {rec.calculation.map((c, i) => (
                          <li key={i} className="text-ad-muted">
                            {c.formula}
                            <span className="block text-ad-faint">
                              {Object.entries(c.values)
                                .map(([k, v]) => `${k} = ${v === null ? "—" : v}`)
                                .join(" · ")}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                )}
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button size="xs" variant="ghost" onClick={() => setOpenId(expanded ? null : rec.id)}>
                    {expanded ? "Masquer le calcul" : "Voir le calcul et les indicateurs"}
                  </Button>
                  {writable && rec.status === "open" && (
                    <>
                      <Button size="xs" loading={busy === rec.id} onClick={() => void setStatus(rec, "acknowledged")}>
                        Prendre en compte
                      </Button>
                      <Button size="xs" variant="ghost" onClick={() => void setStatus(rec, "dismissed")}>
                        Écarter
                      </Button>
                    </>
                  )}
                  {writable && rec.status !== "open" && (
                    <Button size="xs" variant="ghost" onClick={() => void setStatus(rec, "open")}>
                      Rouvrir
                    </Button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

/* ------------------------------------------------------------------ settings */

const FIELDS: { key: string; label: string; hint: string; step?: number; pct?: boolean }[] = [
  { key: "minImpressions", label: "Impressions minimales", hint: "Sous ce seuil, une publicité n’est pas jugée." },
  { key: "minClicks", label: "Clics minimaux", hint: "Seuil de fiabilité des taux de clic." },
  { key: "minConversions", label: "Achats Meta minimaux", hint: "Achats attribués nécessaires pour juger le coût par achat." },
  { key: "minSpendDzd", label: "Dépense minimale (DA)", hint: "Dépense convertie en DA nécessaire avant tout jugement." },
  { key: "minBackendOrders", label: "Commandes réelles minimales", hint: "Commandes attribuées nécessaires pour juger la livraison." },
  { key: "attributionDelayDays", label: "Jours récents exclus", hint: "Délai d’attribution : Meta révise encore ces jours-là." },
  { key: "maxDataAgeHours", label: "Âge maximal des données (heures)", hint: "Au-delà, les données sont considérées anciennes." },
  { key: "anomalyZ", label: "Seuil d’anomalie (z robuste)", hint: "Écart à la normale à partir duquel une valeur est anormale.", step: 0.1 },
  { key: "historyDays", label: "Historique utilisé (jours)", hint: "Fenêtre des tendances et anomalies." },
  { key: "fatigueFrequency", label: "Répétition de fatigue", hint: "Fréquence à partir de laquelle on suspecte une fatigue.", step: 0.1 },
  { key: "materialChange", label: "Variation significative", hint: "Variation relative jugée significative (0,2 = 20 %).", step: 0.05 },
  { key: "minDeliveryRate", label: "Taux de livraison minimal", hint: "Entre 0 et 1 (0,65 = 65 %).", step: 0.01 },
  { key: "minConfirmationRate", label: "Taux de confirmation minimal", hint: "Entre 0 et 1.", step: 0.01 },
  { key: "divergenceTolerance", label: "Tolérance d’écart Meta / commandes", hint: "Écart relatif toléré (0,3 = 30 %).", step: 0.05 },
  { key: "scalingUtilisation", label: "Utilisation du budget pour monter en charge", hint: "0,8 = 80 % du budget quotidien consommé.", step: 0.05 },
  { key: "consecutiveFailuresToPause", label: "Échecs consécutifs avant pause proposée", hint: "Fenêtres d’analyse distinctes." },
  { key: "cooldownHours", label: "Délai de repos (heures)", hint: "Délai minimal entre deux propositions sur la même publicité." },
  { key: "repeatProtectionHours", label: "Protection contre la répétition (heures)", hint: "Aucune nouvelle proposition identique pendant ce délai." },
];

function SettingsDrawer({ writable, onClose }: { writable: boolean; onClose: () => void }) {
  const q = useApi<{ version: number | null; settings: Record<string, number> }>("/admin/intelligence/settings");
  const toast = useToast();
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const [conf, setConf] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const base = q.data?.settings;
  const value = (k: string) => draft?.[k] ?? (base ? String(base[k]).replace(".", ",") : "");
  const confidence = conf ?? (base ? String(base.confidence) : "0.95");

  const save = async () => {
    if (!base) return;
    const changed: Record<string, number> = {};
    for (const f of FIELDS) {
      if (draft?.[f.key] === undefined) continue;
      const n = Number(draft[f.key].replace(",", "."));
      if (Number.isNaN(n)) {
        setErrors({ [f.key]: "Nombre invalide" });
        return;
      }
      if (n !== base[f.key]) changed[f.key] = n;
    }
    if (conf !== null && Number(conf) !== base.confidence) changed.confidence = Number(conf);
    if (!Object.keys(changed).length) return toast.error("Aucun changement à enregistrer");
    if (!note.trim()) return setErrors({ note: "Indiquez la raison de ce changement" });
    setPending(true);
    setErrors({});
    try {
      await adminApi("/admin/intelligence/settings", { method: "PUT", body: { settings: changed, note: note.trim() } });
      invalidate("/admin/intelligence/settings");
      toast.success("Nouvelle version des règles enregistrée");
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
      width={560}
      title="Seuils et règles d’analyse"
      description={q.data ? `Version ${q.data.version ?? "par défaut"} · chaque modification crée une nouvelle version, auditée. Les seuils par défaut sont raisonnables mais pas calibrés sur votre historique.` : undefined}
      footer={
        writable && (
          <>
            <Button onClick={onClose}>Fermer</Button>
            <Button variant="primary" loading={pending} onClick={save}>
              Enregistrer une nouvelle version
            </Button>
          </>
        )
      }
    >
      {q.error && !q.data ? (
        <ErrorState error={q.error} onRetry={q.reload} />
      ) : !base ? (
        <Skeleton className="h-64 w-full" />
      ) : (
        <div className="space-y-4">
          <Field label="Niveau de confiance statistique" htmlFor="is-conf">
            <Segmented ariaLabel="Niveau de confiance" value={confidence} onChange={setConf} options={[{ value: "0.9", label: "90 %" }, { value: "0.95", label: "95 %" }, { value: "0.99", label: "99 %" }]} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            {FIELDS.map((f) => (
              <Field key={f.key} label={f.label} htmlFor={`is-${f.key}`} hint={f.hint} error={errors[f.key]}>
                <Input id={`is-${f.key}`} inputMode="decimal" value={value(f.key)} disabled={!writable} invalid={Boolean(errors[f.key])} onChange={(e) => setDraft({ ...(draft ?? {}), [f.key]: e.target.value.replace(/[^\d,.]/g, "") })} />
              </Field>
            ))}
          </div>
          {writable && (
            <Field label="Raison du changement" htmlFor="is-note" error={errors.note}>
              <Input id="is-note" value={note} maxLength={300} invalid={Boolean(errors.note)} onChange={(e) => setNote(e.target.value)} />
            </Field>
          )}
        </div>
      )}
    </Drawer>
  );
}

/* ------------------------------------------------------------------ automation */

interface AutomationData {
  settings: { globalEnabled: boolean; killSwitch: boolean; dryRun: boolean; scope: string; updatedAt: string };
  overrides: { id: string; adId: string; kind: string; reason: string | null; createdAt: string }[];
  actions: { id: string; adId: string; action: string; origin: string; outcome: string; guards: unknown; context: unknown; error: string | null; createdAt: string }[];
  executionEnabled: false;
}

const OUTCOME: Record<string, { label: string; tone: Tone }> = {
  proposed: { label: "Proposée", tone: "blue" },
  dry_run: { label: "Simulation", tone: "violet" },
  executed: { label: "Exécutée", tone: "green" },
  skipped_guard: { label: "Bloquée par une garde", tone: "amber" },
  failed: { label: "Échec", tone: "red" },
};
const ACTION: Record<string, string> = { pause_ad: "Mettre la publicité en pause", resume_ad: "Réactiver la publicité" };
const GUARD: Record<string, string> = {
  scope_ad: "Portée limitée à une publicité",
  global_switch: "Interrupteur général",
  kill_switch: "Arrêt d’urgence",
  manual_override: "Exclusion manuelle",
  data_fresh: "Données récentes",
  consecutive_failures: "Échecs consécutifs",
  cooldown: "Délai de repos",
  repeat_protection: "Protection contre la répétition",
};
const OVERRIDE_KIND: Record<string, string> = { never_auto_pause: "Ne jamais proposer de pause", manual_hold: "Maintien manuel" };

function Automation() {
  const q = useApi<AutomationData>("/admin/intelligence/automation");
  const { busy, run } = useAction();
  const [adId, setAdId] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  const s = q.data.settings;
  const put = (body: Record<string, boolean>, ok: string) => run("sw", () => adminApi("/admin/intelligence/automation", { method: "PUT", body }), { ok, fail: "Mise à jour impossible", invalidates: ["/admin/intelligence/automation"] });

  const cols: Column<AutomationData["actions"][number]>[] = [
    { id: "at", header: "Date", primary: true, cell: (a) => fmtDateTime(a.createdAt) },
    { id: "ad", header: "Publicité", mobile: true, cell: (a) => <Mono>{a.adId}</Mono> },
    { id: "action", header: "Action", cell: (a) => ACTION[a.action] ?? a.action },
    { id: "outcome", header: "Résultat", mobile: true, cell: (a) => <Badge tone={OUTCOME[a.outcome]?.tone}>{OUTCOME[a.outcome]?.label ?? a.outcome}</Badge> },
    { id: "origin", header: "Origine", cell: (a) => (a.origin === "rule" ? "Règle" : "Manuelle") },
  ];

  return (
    <>
      <div className="mb-5 flex items-start gap-3 rounded-lg border border-ad-amber/40 bg-ad-amber-soft px-4 py-3 text-[13px]" role="note">
        <Lock size={16} className="mt-0.5 shrink-0 text-ad-amber" />
        <p>
          <strong>L’exécution est désactivée dans cette version.</strong> Aucune publicité n’est modifiée sur Meta : les règles ci-dessous ne produisent que des propositions en mode simulation, limitées à la mise en pause de publicités individuelles. Aucune modification de budget, de campagne ou d’ensemble de publicités n’est jamais faite.
        </p>
      </div>

      <div className="mb-5 grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader title="Commandes de sécurité" description="Même activés, ces réglages ne déclenchent aucune action réelle." />
          <div className="space-y-4">
            <Switch checked={s.killSwitch} onChange={(v) => void put({ killSwitch: v }, v ? "Arrêt d’urgence activé" : "Arrêt d’urgence désactivé")} label="Arrêt d’urgence" description="Bloque immédiatement toute proposition d’action." id="au-kill" />
            <Switch checked={s.globalEnabled} onChange={(v) => void put({ globalEnabled: v }, v ? "Interrupteur général activé" : "Interrupteur général désactivé")} label="Interrupteur général" description="Désactivé par défaut. Nécessaire pour qu’une règle puisse produire une proposition." id="au-global" />
            <Switch checked={s.dryRun} onChange={(v) => void put({ dryRun: v }, v ? "Mode simulation activé" : "Mode simulation désactivé")} label="Mode simulation" description="Les propositions sont seulement journalisées. L’exécution reste impossible." id="au-dry" />
          </div>
          <p className="mt-4 text-xs text-ad-faint">Portée : {s.scope === "ad" ? "publicité individuelle uniquement" : s.scope}. Dernière modification : {fmtDateTime(s.updatedAt)}.</p>
        </Card>
        <Card>
          <CardHeader title="Publicités exclues" description="Une publicité exclue n’est jamais proposée à la pause." />
          <form
            className="mb-3 flex items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (!adId.trim()) return;
              void run("ov", () => adminApi("/admin/intelligence/automation/overrides", { method: "POST", body: { adId: adId.trim(), kind: "never_auto_pause" } }), { ok: "Publicité exclue", fail: "Ajout impossible", invalidates: ["/admin/intelligence/automation"] }).then((r) => r !== undefined && setAdId(""));
            }}
          >
            <div className="min-w-0 flex-1">
              <Input aria-label="Identifiant Meta de la publicité" placeholder="Identifiant Meta de la publicité" inputMode="numeric" value={adId} onChange={(e) => setAdId(e.target.value.replace(/\D/g, ""))} />
            </div>
            <Button type="submit" size="md" loading={busy === "ov"} disabled={!adId.trim()}>
              Exclure
            </Button>
          </form>
          {q.data.overrides.length === 0 ? (
            <p className="text-[13px] text-ad-muted">Aucune exclusion.</p>
          ) : (
            <ul className="divide-y divide-ad-border text-[13px]">
              {q.data.overrides.map((o) => (
                <li key={o.id} className="flex items-center justify-between gap-3 py-2">
                  <span>
                    <Mono>{o.adId}</Mono> <span className="ml-1 text-xs text-ad-muted">{OVERRIDE_KIND[o.kind] ?? o.kind}</span>
                  </span>
                  <Button size="xs" variant="ghost" onClick={() => void run(o.id, () => adminApi("/admin/intelligence/automation/overrides", { method: "DELETE", body: { adId: o.adId, kind: o.kind } }), { ok: "Exclusion retirée", fail: "Suppression impossible", invalidates: ["/admin/intelligence/automation"] })}>
                    Retirer
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <Card padded={false}>
        <div className="px-4 pt-4 sm:px-5">
          <CardHeader title="Journal des propositions" description="Toutes les propositions et les gardes évaluées. Aucune n’a été exécutée." />
        </div>
        <DataTable
          label="Journal d’automatisation"
          rows={q.data.actions}
          rowId={(a) => a.id}
          columns={cols}
          onRowClick={(a) => setOpen(open === a.id ? null : a.id)}
          empty={<EmptyState icon={<Download size={18} />} title="Aucune proposition enregistrée" description="Les propositions apparaissent après une analyse, lorsqu’une publicité échoue de façon répétée." />}
        />
        {open && (
          <div className="border-t border-ad-border px-4 py-3 text-[13px] sm:px-5">
            <p className="mb-2 font-medium">Gardes évaluées</p>
            <ul className="space-y-1">
              {(q.data.actions.find((a) => a.id === open)?.guards as { name: string; ok: boolean; detail: string }[] | undefined)?.map((g) => (
                <li key={g.name} className="flex items-start gap-2">
                  <Badge tone={g.ok ? "green" : "red"}>{g.ok ? "Réunie" : "Bloquante"}</Badge>
                  <span>
                    <span className="font-medium">{GUARD[g.name] ?? g.name}</span> <span className="text-ad-muted">— {g.detail}</span>
                  </span>
                </li>
              )) ?? <li className="text-ad-muted">Aucun détail.</li>}
            </ul>
          </div>
        )}
      </Card>
    </>
  );
}
