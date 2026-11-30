"use client";

import { useState } from "react";
import { CircleCheck, CircleDashed, KeyRound, Plug, Plus, RefreshCw, Trash2 } from "lucide-react";
import { ApiError, adminApi, errorMessage, frenchFields, invalidate, useApi, withQuery } from "../../lib/client";
import { fmtDate, fmtDateTime, fxRate } from "../../lib/format";
import { MAPPING_RESULT, ORDER_STATUS, ISSUE_REASON } from "../../lib/labels-fr";
import type { MappingResult } from "@/lib/domain";
import { DataTable, type Column } from "../../data/table";
import { Badge, Button, Card, CardHeader, EmptyState, ErrorState, Field, Input, Mono, PageHeader, Skeleton, Switch } from "../../ui/core";
import { DatePicker } from "../../ui/date-picker";
import { Drawer, Select, Tabs, useConfirm, useToast } from "../../ui/overlay";
import { useSession } from "../../shell/session";
import { FreshnessStrip, useAction } from "./shared";

type Tab = "zr" | "meta" | "accounts" | "mapping";

export function IntegrationsPage() {
  const { can } = useSession();
  const manage = can("integrations:manage");
  const [tab, setTab] = useState<Tab>("zr");
  return (
    <>
      <PageHeader title="Intégrations" description="Connexions à ZR Express et à Meta. Les identifiants sont chiffrés, ne sont jamais réaffichés et chaque changement est audité." />
      <FreshnessStrip />
      <Tabs
        value={tab}
        onChange={setTab}
        className="mb-5"
        tabs={[
          { value: "zr", label: "ZR Express" },
          { value: "meta", label: "Meta (Pixel et API)" },
          { value: "accounts", label: "Comptes publicitaires et change" },
          { value: "mapping", label: "Statuts transporteur" },
        ]}
      />
      {tab === "zr" && <ZrSection manage={manage} />}
      {tab === "meta" && <MetaSection manage={manage} />}
      {tab === "accounts" && <AccountsSection writable={can("finance:write")} manage={manage} />}
      {tab === "mapping" && <MappingSection manage={manage} />}
    </>
  );
}

const Connected = ({ ok, children }: { ok: boolean; children: string }) => (
  <Badge tone={ok ? "green" : "neutral"}>
    {ok ? <CircleCheck size={12} /> : <CircleDashed size={12} />} {children}
  </Badge>
);

/* ------------------------------------------------------------------ ZR Express */

interface ZrView {
  status: { enabled: boolean; configured: boolean; tenantId: string | null; baseUrl: string };
  credentials: { kind: string; configured: boolean; last4: string | null; savedAt: string | null }[];
}

function ZrSection({ manage }: { manage: boolean }) {
  const q = useApi<ZrView>(manage ? "/admin/integrations/zr-express" : null);
  const { busy, run } = useAction();
  const confirm = useConfirm();
  const [tenantId, setTenantId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [test, setTest] = useState<string | null>(null);
  if (!manage) return <Card><EmptyState title="Accès réservé" description="Seuls les administrateurs gèrent les intégrations." /></Card>;
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Skeleton className="h-48 w-full" />;
  const { status } = q.data;
  const key = q.data.credentials.find((c) => c.kind === "api_key");

  const save = async () => {
    setErrors({});
    const r = await run(
      "save",
      async () => {
        try {
          return await adminApi("/admin/integrations/zr-express", { method: "PUT", body: { tenantId: tenantId.trim(), apiKey: apiKey.trim() } });
        } catch (err) {
          if (err instanceof ApiError && err.fields) setErrors(frenchFields(err.fields));
          throw err;
        }
      },
      { ok: "Identifiants ZR Express enregistrés", fail: "Enregistrement impossible", invalidates: ["/admin/integrations"] },
    );
    if (r) setApiKey("");
  };

  return (
    <div className="grid gap-5 xl:grid-cols-2">
      <Card>
        <CardHeader title="Identifiants de votre compte ZR Express" description="Compte propre à hanutek (pas le compte de référence). Accès en lecture seule : hanutek ne crée ni ne modifie jamais de colis chez ZR." actions={<Connected ok={status.configured}>{status.configured ? "Configuré" : "Non configuré"}</Connected>} />
        {!status.configured && <p className="mb-3 rounded-md bg-ad-subtle px-3 py-2 text-xs text-ad-muted">Identifiants ZR Express non configurés : aucun statut ZR n’est affiché et les statuts de commande restent gérés à la main.</p>}
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Field label="Identifiant du compte (X-Tenant)" htmlFor="zr-tenant" error={errors.tenantId} hint={status.tenantId ? `Actuel : ${status.tenantId}` : undefined}>
            <Input id="zr-tenant" value={tenantId} placeholder={status.tenantId ?? "00000000-0000-0000-0000-000000000000"} invalid={Boolean(errors.tenantId)} onChange={(e) => setTenantId(e.target.value)} autoComplete="off" />
          </Field>
          <Field label="Clé d’API" htmlFor="zr-key" error={errors.apiKey} hint={key?.configured ? `Clé enregistrée se terminant par ${key.last4} (enregistrée le ${fmtDateTime(key.savedAt)}). Elle ne peut pas être réaffichée.` : "Saisie unique ; stockée chiffrée."}>
            <Input id="zr-key" type="password" value={apiKey} invalid={Boolean(errors.apiKey)} onChange={(e) => setApiKey(e.target.value)} autoComplete="new-password" />
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" size="sm" loading={busy === "save"} disabled={!tenantId.trim() || !apiKey.trim()}>
              <KeyRound size={14} /> Enregistrer les identifiants
            </Button>
            <Button
              size="sm"
              disabled={!status.configured}
              loading={busy === "test"}
              onClick={async () => {
                setTest(null);
                try {
                  const r = await run("test", () => adminApi<{ ok: boolean; workflows: number }>("/admin/integrations/zr-express/test", { method: "POST" }), { fail: "Connexion impossible" });
                  if (r) setTest(`Connexion réussie (${r.workflows} workflow lu).`);
                } catch {}
              }}
            >
              <Plug size={14} /> Tester la connexion
            </Button>
            {status.configured && (
              <Button
                size="sm"
                variant="danger-ghost"
                onClick={async () => {
                  if (!(await confirm({ title: "Supprimer les identifiants ZR Express ?", description: "La synchronisation s’arrête. Les données déjà récupérées sont conservées.", confirmLabel: "Supprimer", variant: "danger" }))) return;
                  await run("revoke", () => adminApi("/admin/integrations/zr-express", { method: "DELETE" }), { ok: "Identifiants supprimés", fail: "Suppression impossible", invalidates: ["/admin/integrations"] });
                }}
              >
                <Trash2 size={14} /> Supprimer
              </Button>
            )}
          </div>
          {test && <p className="text-xs text-ad-green">{test}</p>}
        </form>
      </Card>

      <Card>
        <CardHeader title="Synchronisation" description="La synchronisation planifiée utilise ces mêmes actions. ZR reste la source officielle des états de colis." />
        <div className="space-y-3">
          {[
            { id: "catalog", label: "Catalogue des statuts ZR", help: "Récupère les statuts de votre compte.", path: "/admin/courier/catalog/sync" },
            { id: "parcels", label: "États des colis", help: "Met à jour les commandes ayant un numéro de suivi ZR.", path: "/admin/courier/parcels/sync" },
            { id: "payments", label: "Paiements ZR (données brutes)", help: "Importés « à vérifier », jamais affectés automatiquement.", path: "/admin/courier/payments/sync" },
          ].map((s) => (
            <div key={s.id} className="flex items-center justify-between gap-3 rounded-lg border border-ad-border p-3">
              <div className="min-w-0 text-[13px]">
                <p className="font-medium">{s.label}</p>
                <p className="text-xs text-ad-muted">{s.help}</p>
              </div>
              <Button size="sm" disabled={!status.configured} loading={busy === s.id} onClick={() => void run(s.id, () => adminApi(s.path, { method: "POST" }), { ok: `${s.label} : synchronisation terminée`, fail: "Synchronisation impossible", invalidates: ["/admin/marketing/sync-runs", "/admin/courier", "/admin/finance"] })}>
                <RefreshCw size={14} /> Lancer
              </Button>
            </div>
          ))}
        </div>
        <p className="mt-4 text-xs text-ad-faint">Le lien commande ↔ colis se fait par le numéro de suivi saisi sur la commande. Les webhooks ZR sont désactivés tant que leur format n’est pas documenté ; l’interrogation régulière fait foi.</p>
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ Meta */

interface MetaView {
  enabled: boolean;
  config: { pixelId?: string; pixelEnabled: boolean; capiEnabled: boolean; testEventCode?: string; lifecycleEvents: boolean; matchKeys: string[]; attributionWindows: string[] };
  credentials: { kind: string; configured: boolean; last4: string | null; savedAt: string | null }[];
  urlParameters: string;
}

const MATCH_KEY: Record<string, string> = { em: "E-mail", ph: "Téléphone", fn: "Prénom", ln: "Nom", ct: "Ville", zp: "Code postal", country: "Pays", external_id: "Identifiant externe" };
const ATTR_WINDOW: Record<string, string> = { "1d_click": "1 jour après clic", "7d_click": "7 jours après clic", "28d_click": "28 jours après clic", "1d_view": "1 jour après vue", "7d_view": "7 jours après vue" };

function MetaSection({ manage }: { manage: boolean }) {
  const q = useApi<MetaView>(manage ? "/admin/integrations/meta" : null);
  const diag = useApi<{ days: number; orders: number; purchaseRows: number; duplicatePurchases: number; purchasesWithoutConsent: number; ordersAttributedToAd: number; byStatus: { eventName: string; status: string; n: number }[]; oldestPending: string | null }>("/admin/marketing/capi/diagnostics?days=7");
  const { busy, run } = useAction();
  const toast = useToast();
  const [token, setToken] = useState("");
  const [capiToken, setCapiToken] = useState("");
  const [pixel, setPixel] = useState<string | null>(null);
  const [test, setTest] = useState<string | null>(null);
  if (!manage) return <Card><EmptyState title="Accès réservé" description="Seuls les administrateurs gèrent les intégrations." /></Card>;
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={q.reload} />;
  if (!q.data) return <Skeleton className="h-48 w-full" />;
  const c = q.data.config;
  const cred = (k: string) => q.data!.credentials.find((x) => x.kind === k);
  const put = (body: Record<string, unknown>, ok: string) => run("put", () => adminApi("/admin/integrations/meta", { method: "PUT", body }), { ok, fail: "Enregistrement impossible", invalidates: ["/admin/integrations/meta"] });
  const sysTok = cred("system_user_token");
  const capiTok = cred("capi_token");

  return (
    <div className="space-y-5">
      <div className="grid gap-5 xl:grid-cols-2">
        <Card>
          <CardHeader title="API Marketing (lecture seule)" description="Jeton d’utilisateur système avec la seule permission « ads_read ». hanutek ne modifie rien chez Meta." actions={<Connected ok={Boolean(sysTok?.configured)}>{sysTok?.configured ? "Jeton enregistré" : "Non configuré"}</Connected>} />
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void run("tok", () => adminApi("/admin/integrations/meta/token", { method: "PUT", body: { token: token.trim() } }), { ok: "Jeton Meta validé et enregistré", fail: "Jeton refusé", invalidates: ["/admin/integrations/meta"] }).then((r) => r && setToken(""));
            }}
          >
            <Field label="Jeton d’accès" htmlFor="mt-token" hint={sysTok?.configured ? `Jeton enregistré se terminant par ${sysTok.last4}. Il est vérifié auprès de Meta avant enregistrement.` : "Vérifié auprès de Meta avant enregistrement, puis chiffré."}>
              <Input id="mt-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} autoComplete="new-password" />
            </Field>
            <Button type="submit" variant="primary" size="sm" loading={busy === "tok"} disabled={token.trim().length < 20}>
              <KeyRound size={14} /> Valider et enregistrer
            </Button>
          </form>
        </Card>

        <Card>
          <CardHeader title="Pixel et API de conversions" description="Le Pixel ne se charge qu’avec le consentement du visiteur. L’événement « Purchase » correspond à une commande soumise, envoyé une seule fois." />
          <div className="space-y-4">
            <Field label="Identifiant du Pixel" htmlFor="mt-pixel">
              <div className="flex gap-2">
                <Input id="mt-pixel" inputMode="numeric" value={pixel ?? c.pixelId ?? ""} onChange={(e) => setPixel(e.target.value.replace(/\D/g, ""))} />
                <Button size="md" loading={busy === "put"} disabled={pixel === null || pixel === (c.pixelId ?? "")} onClick={() => void put({ pixelId: pixel }, "Identifiant du Pixel enregistré").then(() => setPixel(null))}>
                  Enregistrer
                </Button>
              </div>
            </Field>
            <Switch checked={c.pixelEnabled} id="mt-px-on" onChange={(v) => void put({ pixelEnabled: v }, v ? "Pixel activé" : "Pixel désactivé")} label="Pixel navigateur" description="Chargé uniquement après acceptation du bandeau de consentement." />
            <Switch checked={c.capiEnabled} id="mt-capi-on" onChange={(v) => void put({ capiEnabled: v }, v ? "API de conversions activée" : "API de conversions désactivée")} label="API de conversions (serveur)" description="Nécessite le jeton ci-dessous. Données client hachées, uniquement avec consentement." />
            <Switch checked={c.lifecycleEvents} id="mt-life" onChange={(v) => void put({ lifecycleEvents: v }, v ? "Événements de cycle de vie activés" : "Événements de cycle de vie désactivés")} label="Événements de cycle de vie personnalisés" description="Désactivé par défaut ; jamais nommés « Purchase »." />
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                void run("capi", () => adminApi("/admin/integrations/meta", { method: "PUT", body: { capiToken: capiToken.trim() } }), { ok: "Jeton de l’API de conversions enregistré", fail: "Enregistrement impossible", invalidates: ["/admin/integrations/meta"] }).then((r) => r && setCapiToken(""));
              }}
            >
              <Field label="Jeton de l’API de conversions" htmlFor="mt-capi" hint={capiTok?.configured ? `Jeton enregistré se terminant par ${capiTok.last4}.` : "Gestionnaire d’événements → jeu de données → paramètres."}>
                <div className="flex gap-2">
                  <Input id="mt-capi" type="password" value={capiToken} onChange={(e) => setCapiToken(e.target.value)} autoComplete="new-password" />
                  <Button type="submit" loading={busy === "capi"} disabled={capiToken.trim().length < 20}>
                    Enregistrer
                  </Button>
                </div>
              </Field>
            </form>
            <Field label="Code d’événement de test" optional htmlFor="mt-test" hint="Les événements envoyés avec ce code ne comptent pas dans vos rapports. Videz le champ pour passer en production.">
              <div className="flex gap-2">
                <Input id="mt-test" value={test ?? c.testEventCode ?? ""} onChange={(e) => setTest(e.target.value.replace(/[^A-Za-z0-9]/g, ""))} />
                <Button disabled={test === null} onClick={() => void put({ testEventCode: test }, "Code de test enregistré").then(() => setTest(null))}>
                  Enregistrer
                </Button>
              </div>
            </Field>
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Paramètres d’URL à ajouter à vos publicités" description="Copiez cette chaîne dans le champ « Paramètres d’URL » de chaque publicité pour relier les commandes réelles aux campagnes, ensembles et publicités." />
        <div className="flex items-center gap-2">
          <Mono className="block min-w-0 flex-1 break-all rounded-md bg-ad-subtle px-3 py-2 text-xs">{q.data.urlParameters}</Mono>
          <Button size="sm" onClick={() => void navigator.clipboard.writeText(q.data!.urlParameters).then(() => toast.success("Paramètres copiés"))}>
            Copier
          </Button>
        </div>
        <p className="mt-3 text-xs text-ad-muted">
          Fenêtres d’attribution suivies : {c.attributionWindows.map((w) => ATTR_WINDOW[w] ?? w).join(", ")}. Données client envoyées (hachées) : {c.matchKeys.map((k) => MATCH_KEY[k] ?? k).join(", ") || "aucune"}.
        </p>
      </Card>

      <Card>
        <CardHeader title="Santé de l’API de conversions" description="Sur les 7 derniers jours." />
        {!diag.data ? (
          <Skeleton className="h-16 w-full" />
        ) : (
          <dl className="grid gap-3 text-[13px] sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Commandes", diag.data.orders],
              ["Événements « Purchase » créés", diag.data.purchaseRows],
              ["Doublons de « Purchase »", diag.data.duplicatePurchases],
              ["Commandes attribuées à une publicité", diag.data.ordersAttributedToAd],
            ].map(([l, v]) => (
              <div key={String(l)}>
                <dt className="text-xs text-ad-muted">{l}</dt>
                <dd className="tnum font-medium">{v}</dd>
              </div>
            ))}
          </dl>
        )}
        {diag.data && diag.data.byStatus.length > 0 && (
          <p className="mt-3 text-xs text-ad-muted">
            File d’envoi : {diag.data.byStatus.map((s) => `${s.eventName} ${s.status} (${s.n})`).join(" · ")}
            {diag.data.oldestPending ? ` · plus ancien en attente : ${fmtDateTime(diag.data.oldestPending)}` : ""}
          </p>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------------------------------------------ ad accounts & FX */

interface AdAccount {
  id: string;
  metaAccountId: string;
  name: string;
  configuredCurrency: string | null;
  metaReportedCurrency: string | null;
  timezone: string | null;
  currencyMismatch: boolean;
}
interface FxRow {
  id: string;
  currency: string;
  rateDzd: string;
  effectiveFrom: string;
  note: string | null;
  superseded: boolean;
  supersedesId: string | null;
}

function AccountsSection({ writable, manage }: { writable: boolean; manage: boolean }) {
  const q = useApi<{ items: AdAccount[] }>("/admin/finance/ad-accounts");
  const { busy, run } = useAction();
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<AdAccount | null>(null);
  const cols: Column<AdAccount>[] = [
    { id: "name", header: "Compte", primary: true, cell: (a) => (<span><span className="block font-medium">{a.name}</span><Mono className="text-xs text-ad-faint">{a.metaAccountId}</Mono></span>) },
    { id: "cur", header: "Devise configurée", mobile: true, cell: (a) => (a.configuredCurrency ? <Badge tone="green">{a.configuredCurrency}</Badge> : <Badge tone="red">À configurer</Badge>) },
    { id: "meta", header: "Devise déclarée par Meta", cell: (a) => (a.metaReportedCurrency ? <span className={a.currencyMismatch ? "text-ad-red" : undefined}>{a.metaReportedCurrency}{a.currencyMismatch ? " ≠" : ""}</span> : <span className="text-ad-faint">—</span>) },
    { id: "tz", header: "Fuseau horaire", cell: (a) => a.timezone ?? <span className="text-ad-faint">—</span> },
  ];
  return (
    <>
      <p className="mb-4 max-w-3xl text-[13px] text-ad-muted">
        La devise de chaque compte publicitaire et ses taux de change vers le dinar sont saisis par vous. Rien n’est supposé, aucun taux n’est récupéré automatiquement : sans taux, les dépenses restent « Incomplet — taux de change manquant ».
      </p>
      <Card padded={false}>
        <div className="px-4 pt-4 sm:px-5">
          <CardHeader
            title="Comptes publicitaires"
            actions={
              <div className="flex gap-2">
                {manage && (
                  <Button size="sm" loading={busy === "disc"} onClick={() => void run("disc", () => adminApi("/admin/marketing/sync", { method: "POST", body: { scope: "accounts" } }), { ok: "Comptes synchronisés", fail: "Synchronisation impossible", invalidates: ["/admin/finance/ad-accounts"] })}>
                    <RefreshCw size={14} /> Récupérer chez Meta
                  </Button>
                )}
                {writable && (
                  <Button size="sm" onClick={() => setAdding(true)}>
                    <Plus size={14} /> Ajouter un compte
                  </Button>
                )}
              </div>
            }
          />
        </div>
        <DataTable label="Comptes publicitaires" rows={q.data?.items} rowId={(a) => a.id} columns={cols} loading={q.loading} error={q.error} onRetry={q.reload} onRowClick={(a) => setOpen(a)} empty={<EmptyState title="Aucun compte publicitaire" description="Enregistrez le jeton Meta puis récupérez vos comptes, ou ajoutez-en un avec son identifiant « act_… »." />} />
      </Card>
      {adding && <AddAccountDrawer onClose={() => setAdding(false)} />}
      {open && <AccountDrawer account={open} writable={writable} onClose={() => setOpen(null)} />}
    </>
  );
}

function AddAccountDrawer({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({ metaAccountId: "act_", name: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, setPending] = useState(false);
  const save = async () => {
    setPending(true);
    setErrors({});
    try {
      await adminApi("/admin/finance/ad-accounts", { method: "POST", body: { metaAccountId: f.metaAccountId.trim(), name: f.name.trim() } });
      invalidate("/admin/finance/ad-accounts");
      toast.success("Compte ajouté");
      onClose();
    } catch (err) {
      if (err instanceof ApiError && err.fields) setErrors(frenchFields(err.fields));
      toast.error("Ajout impossible", errorMessage(err));
      setPending(false);
    }
  };
  return (
    <Drawer open onClose={onClose} title="Ajouter un compte publicitaire" footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" loading={pending} onClick={save}>Ajouter</Button></>}>
      <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Field label="Identifiant Meta" htmlFor="aa-id" error={errors.metaAccountId} hint="Au format act_1234567890.">
          <Input id="aa-id" value={f.metaAccountId} invalid={Boolean(errors.metaAccountId)} onChange={(e) => setF({ ...f, metaAccountId: e.target.value })} data-autofocus />
        </Field>
        <Field label="Nom" htmlFor="aa-name" error={errors.name}>
          <Input id="aa-name" value={f.name} maxLength={120} invalid={Boolean(errors.name)} onChange={(e) => setF({ ...f, name: e.target.value })} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Drawer>
  );
}

function AccountDrawer({ account, writable, onClose }: { account: AdAccount; writable: boolean; onClose: () => void }) {
  const rates = useApi<{ items: FxRow[] }>(`/admin/finance/ad-accounts/${account.id}/fx-rates`);
  const today = new Date().toISOString().slice(0, 10);
  const { busy, run } = useAction();
  const [cur, setCur] = useState({ currency: account.configuredCurrency ?? "", from: today });
  const [fx, setFx] = useState({ currency: account.configuredCurrency ?? "", rate: "", from: today, note: "" });
  const refresh = ["/admin/finance/ad-accounts"];
  return (
    <Drawer open onClose={onClose} width={560} title={account.name} description={`${account.metaAccountId} · fuseau ${account.timezone ?? "inconnu"}`}>
      <div className="space-y-6">
        {account.currencyMismatch && <p className="rounded-md bg-ad-red-soft px-3 py-2 text-xs text-ad-red">Meta déclare {account.metaReportedCurrency} alors que {account.configuredCurrency} est configuré. Vérifiez : la devise configurée n’est jamais écrasée automatiquement.</p>}
        <section>
          <h3 className="mb-2 text-[13px] font-semibold">Devise du compte</h3>
          {writable ? (
            <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <Field label="Code devise (ISO)" htmlFor="ac-cur" hint="Ex. USD, EUR, DZD.">
                <Input id="ac-cur" value={cur.currency} maxLength={3} onChange={(e) => setCur({ ...cur, currency: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })} />
              </Field>
              <Field label="À partir du" htmlFor="ac-from">
                <DatePicker id="ac-from" value={cur.from} onChange={(from) => setCur({ ...cur, from })} />
              </Field>
              <Button loading={busy === "cur"} disabled={cur.currency.length !== 3} onClick={() => void run("cur", () => adminApi(`/admin/finance/ad-accounts/${account.id}/currency`, { method: "POST", body: { currency: cur.currency, effectiveFrom: cur.from } }), { ok: "Devise enregistrée", fail: "Enregistrement impossible", invalidates: refresh })}>
                Enregistrer
              </Button>
            </div>
          ) : (
            <p className="text-[13px]">{account.configuredCurrency ?? "Non configurée"}</p>
          )}
          <p className="mt-2 text-xs text-ad-faint">Un changement de devise ne s’applique qu’aux jours à partir de la date indiquée ; l’historique est conservé.</p>
        </section>

        <section>
          <h3 className="mb-2 text-[13px] font-semibold">Taux de change vers le dinar</h3>
          {writable && (
            <div className="mb-3 grid gap-3 rounded-lg border border-ad-border p-3 sm:grid-cols-2">
              <Field label="Devise" htmlFor="fx-cur">
                <Input id="fx-cur" value={fx.currency} maxLength={3} onChange={(e) => setFx({ ...fx, currency: e.target.value.toUpperCase().replace(/[^A-Z]/g, "") })} />
              </Field>
              <Field label={`1 ${fx.currency || "…"} = ? DA`} htmlFor="fx-rate">
                <Input id="fx-rate" inputMode="decimal" value={fx.rate} onChange={(e) => setFx({ ...fx, rate: e.target.value.replace(/[^\d.,]/g, "") })} />
              </Field>
              <Field label="En vigueur à partir du" htmlFor="fx-from">
                <DatePicker id="fx-from" value={fx.from} onChange={(from) => setFx({ ...fx, from })} />
              </Field>
              <Field label="Source du taux" optional htmlFor="fx-note">
                <Input id="fx-note" value={fx.note} maxLength={300} placeholder="ex. taux bancaire du jour" onChange={(e) => setFx({ ...fx, note: e.target.value })} />
              </Field>
              <div className="sm:col-span-2">
                <Button variant="primary" size="sm" loading={busy === "fx"} disabled={fx.currency.length !== 3 || !fx.rate} onClick={() => void run("fx", () => adminApi(`/admin/finance/ad-accounts/${account.id}/fx-rates`, { method: "POST", body: { currency: fx.currency, rateDzd: fx.rate, effectiveFrom: fx.from, note: fx.note.trim() || null } }), { ok: "Taux enregistré", fail: "Enregistrement impossible", invalidates: [`/admin/finance/ad-accounts/${account.id}`, "/admin/finance/summary"] }).then((r) => r && setFx({ ...fx, rate: "", note: "" }))}>
                  Ajouter le taux
                </Button>
              </div>
            </div>
          )}
          {rates.loading ? (
            <Skeleton className="h-16 w-full" />
          ) : !rates.data?.items.length ? (
            <p className="rounded-md bg-ad-amber-soft px-3 py-2 text-xs">Aucun taux saisi : les dépenses de ce compte restent « Incomplet — taux de change manquant ».</p>
          ) : (
            <ul className="divide-y divide-ad-border rounded-lg border border-ad-border text-[13px]">
              {rates.data.items.map((r) => (
                <li key={r.id} className={`flex items-center justify-between gap-3 px-3 py-2 ${r.superseded ? "text-ad-faint line-through" : ""}`}>
                  <span>
                    {fxRate(r.currency, r.rateDzd)}
                    {r.note && <span className="ml-2 text-xs text-ad-muted no-underline">{r.note}</span>}
                  </span>
                  <span className="shrink-0 text-xs text-ad-muted">dès le {fmtDate(r.effectiveFrom)}{r.superseded ? " · corrigé" : ""}</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-ad-faint">L’historique est conservé : une erreur se corrige par un nouveau taux, jamais par une modification. Les rapports figés gardent le taux qu’ils ont utilisé.</p>
        </section>
      </div>
    </Drawer>
  );
}

/* ------------------------------------------------------------------ courier status mapping */

interface CatalogState { id: string; name: string; label: string | null; displayLabel: string | null }
interface Rule {
  id?: string;
  kind: "state" | "situation";
  stateName: string | null;
  situationSlug: string | null;
  isReturn: boolean | null;
  parcelType: string | null;
  internalStatus: string | null;
  issueReason: string | null;
  failedAttemptFrom: string | null;
  fromTemplate: boolean;
  enabled: boolean;
}
interface CourierEvent {
  id: string;
  orderNumber: string | null;
  stateName: string | null;
  stateLabel: string | null;
  situationSlug: string | null;
  isReturn: boolean | null;
  mappingResult: MappingResult;
  occurredAt: string;
}

function MappingSection({ manage }: { manage: boolean }) {
  const catalog = useApi<{ catalog: { version: number; workflowName: string | null; fetchedAt: string } | null; states: CatalogState[]; situations: { id: string; slug: string; label: string | null; stateName: string | null }[] }>("/admin/courier/catalog");
  const mappings = useApi<{ version: { version: number; note: string | null; createdAt: string } | null; rules: Rule[] }>("/admin/courier/mappings");
  const queue = useApi<{ items: CourierEvent[] }>(withQuery("/admin/courier/events", { result: "unmapped,unknown_value,blocked_transition", limit: 100 }));
  const [editing, setEditing] = useState(false);
  const cat = catalog.data;

  const evCols: Column<CourierEvent>[] = [
    { id: "order", header: "Commande", primary: true, cell: (e) => (e.orderNumber ? <Mono className="font-medium">{e.orderNumber}</Mono> : <span className="text-ad-faint">—</span>) },
    { id: "state", header: "Statut ZR (valeur officielle)", mobile: true, cell: (e) => (<span><span className="block font-medium">{e.stateLabel ?? e.stateName ?? "—"}</span><Mono className="text-xs text-ad-faint">{e.stateName}{e.situationSlug ? ` · ${e.situationSlug}` : ""}</Mono></span>) },
    { id: "ret", header: "Retour", cell: (e) => (e.isReturn ? "Oui" : "Non") },
    { id: "res", header: "Résultat", mobile: true, cell: (e) => <Badge tone={MAPPING_RESULT[e.mappingResult].tone}>{MAPPING_RESULT[e.mappingResult].label}</Badge> },
    { id: "at", header: "Reçu le", cell: (e) => fmtDateTime(e.occurredAt) },
  ];
  const ruleCols: Column<Rule>[] = [
    { id: "val", header: "Valeur ZR", primary: true, cell: (r) => <Mono className="font-medium">{r.kind === "state" ? r.stateName : r.situationSlug}</Mono> },
    { id: "kind", header: "Type", cell: (r) => (r.kind === "state" ? "Statut" : "Situation") },
    { id: "ret", header: "Colis retour", cell: (r) => (r.isReturn === null ? "Indifférent" : r.isReturn ? "Oui" : "Non") },
    { id: "to", header: "Devient", mobile: true, cell: (r) => (r.internalStatus ? <Badge tone={ORDER_STATUS[r.internalStatus as keyof typeof ORDER_STATUS]?.tone}>{ORDER_STATUS[r.internalStatus as keyof typeof ORDER_STATUS]?.label ?? r.internalStatus}</Badge> : r.issueReason ? <Badge tone={ISSUE_REASON[r.issueReason as keyof typeof ISSUE_REASON]?.tone}>Motif : {ISSUE_REASON[r.issueReason as keyof typeof ISSUE_REASON]?.label}</Badge> : <span className="text-ad-faint">Aucun changement</span>) },
    { id: "en", header: "Actif", align: "end", cell: (r) => (r.enabled ? <Badge tone="green">Actif</Badge> : <Badge>Inactif</Badge>) },
  ];

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader title="Catalogue des statuts ZR de votre compte" description="Valeurs officielles reçues de ZR, jamais devinées. Elles ne deviennent des statuts de commande que par les règles ci-dessous." />
        {!cat?.catalog ? (
          <p className="rounded-md bg-ad-subtle px-3 py-2 text-[13px] text-ad-muted">Catalogue vide : synchronisez-le depuis l’onglet ZR Express (identifiants requis).</p>
        ) : (
          <>
            <p className="mb-2 text-xs text-ad-muted">
              Workflow « {cat.catalog.workflowName ?? "—"} » · version {cat.catalog.version} · récupéré le {fmtDateTime(cat.catalog.fetchedAt)} · {cat.states.length} statuts
            </p>
            <div className="flex flex-wrap gap-1.5">
              {cat.states.map((s) => (
                <span key={s.id} className="rounded-md border border-ad-border px-2 py-1 text-xs" title={s.name}>
                  {s.displayLabel ?? s.label ?? s.name}
                </span>
              ))}
            </div>
          </>
        )}
      </Card>

      <Card padded={false}>
        <div className="px-4 pt-4 sm:px-5">
          <CardHeader
            title="Statuts à mapper"
            description="Événements ZR non appliqués : valeur non mappée, inconnue du catalogue ou changement de statut refusé. Le statut de la commande n’a pas changé."
          />
        </div>
        <DataTable label="Statuts à mapper" rows={queue.data?.items} rowId={(e) => e.id} columns={evCols} loading={queue.loading} error={queue.error} onRetry={queue.reload} rowHref={(e) => (e.orderNumber ? `/admin/orders/${e.orderNumber}` : "")} empty={<EmptyState title="Rien à mapper" description="Aucun statut ZR en attente de revue." />} />
      </Card>

      <Card padded={false}>
        <div className="px-4 pt-4 sm:px-5">
          <CardHeader
            title="Règles de correspondance"
            description={mappings.data?.version ? `Version ${mappings.data.version.version} · ${fmtDateTime(mappings.data.version.createdAt)}${mappings.data.version.note ? ` · ${mappings.data.version.note}` : ""}` : "Aucune règle active. Elles s’activent après la synchronisation du catalogue."}
            actions={
              manage && cat?.catalog && (
                <Button size="sm" onClick={() => setEditing(true)}>
                  Modifier les règles
                </Button>
              )
            }
          />
        </div>
        <DataTable label="Règles de correspondance" rows={mappings.data?.rules} rowId={(r) => r.id ?? `${r.kind}:${r.stateName}:${r.situationSlug}:${r.isReturn}`} columns={ruleCols} loading={mappings.loading} error={mappings.error} onRetry={mappings.reload} empty={<EmptyState title="Aucune règle" />} />
      </Card>
      {editing && cat && mappings.data && <MappingEditor states={cat.states} situations={cat.situations} rules={mappings.data.rules} onClose={() => setEditing(false)} />}
    </div>
  );
}

function MappingEditor({ states, situations, rules, onClose }: { states: CatalogState[]; situations: { slug: string; label: string | null }[]; rules: Rule[]; onClose: () => void }) {
  const toast = useToast();
  const [list, setList] = useState<Rule[]>(rules);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [draft, setDraft] = useState({ kind: "state" as "state" | "situation", value: "", isReturn: "any", status: "" });
  const statusOptions = Object.entries(ORDER_STATUS).map(([value, v]) => ({ value, label: v.label }));
  const add = () => {
    if (!draft.value) return;
    setList([
      ...list,
      {
        kind: draft.kind,
        stateName: draft.kind === "state" ? draft.value : null,
        situationSlug: draft.kind === "situation" ? draft.value : null,
        isReturn: draft.isReturn === "any" ? null : draft.isReturn === "yes",
        parcelType: null,
        internalStatus: draft.kind === "state" && draft.status ? draft.status : null,
        issueReason: null,
        failedAttemptFrom: null,
        fromTemplate: false,
        enabled: true,
      },
    ]);
    setDraft({ ...draft, value: "", status: "" });
  };
  const save = async () => {
    if (!note.trim()) return toast.error("Indiquez la raison de ce changement");
    setPending(true);
    try {
      await adminApi("/admin/courier/mappings", {
        method: "PUT",
        body: { note: note.trim(), rules: list.map(({ id: _id, ...r }) => r) },
      });
      invalidate("/admin/courier");
      toast.success("Nouvelle version des règles enregistrée");
      onClose();
    } catch (err) {
      toast.error("Enregistrement impossible", errorMessage(err));
      setPending(false);
    }
  };
  return (
    <Drawer open onClose={onClose} width={620} title="Modifier les règles de correspondance" description="Chaque enregistrement crée une nouvelle version. Seules les valeurs du catalogue ZR de votre compte sont proposées." footer={<><Button onClick={onClose}>Annuler</Button><Button variant="primary" loading={pending} onClick={save}>Enregistrer une nouvelle version</Button></>}>
      <div className="space-y-5">
        <div className="grid gap-3 rounded-lg border border-ad-border p-3 sm:grid-cols-2">
          <Field label="Type de valeur" htmlFor="mp-kind">
            <Select id="mp-kind" value={draft.kind} onChange={(kind) => setDraft({ ...draft, kind, value: "", status: "" })} options={[{ value: "state", label: "Statut ZR" }, { value: "situation", label: "Situation ZR" }]} />
          </Field>
          <Field label="Valeur du catalogue" htmlFor="mp-val">
            <Select id="mp-val" value={draft.value} onChange={(value) => setDraft({ ...draft, value })} placeholder="Choisir" options={draft.kind === "state" ? states.map((s) => ({ value: s.name, label: `${s.displayLabel ?? s.label ?? s.name} (${s.name})` })) : situations.map((s) => ({ value: s.slug, label: `${s.label ?? s.slug} (${s.slug})` }))} />
          </Field>
          <Field label="Colis retour" htmlFor="mp-ret">
            <Select id="mp-ret" value={draft.isReturn} onChange={(isReturn) => setDraft({ ...draft, isReturn })} options={[{ value: "any", label: "Indifférent" }, { value: "no", label: "Non" }, { value: "yes", label: "Oui" }]} />
          </Field>
          {draft.kind === "state" && (
            <Field label="Devient le statut" htmlFor="mp-status">
              <Select id="mp-status" value={draft.status} onChange={(status) => setDraft({ ...draft, status })} placeholder="Aucun changement" options={statusOptions} />
            </Field>
          )}
          <div className="sm:col-span-2">
            <Button size="sm" disabled={!draft.value} onClick={add}>
              <Plus size={14} /> Ajouter la règle
            </Button>
          </div>
        </div>
        <ul className="divide-y divide-ad-border rounded-lg border border-ad-border text-[13px]">
          {list.map((r, i) => (
            <li key={i} className="flex items-center justify-between gap-3 px-3 py-2">
              <span className="min-w-0">
                <Mono className="font-medium">{r.kind === "state" ? r.stateName : r.situationSlug}</Mono>
                <span className="ml-2 text-xs text-ad-muted">
                  {r.isReturn === null ? "" : r.isReturn ? "retour · " : "hors retour · "}
                  {r.internalStatus ? `→ ${ORDER_STATUS[r.internalStatus as keyof typeof ORDER_STATUS]?.label}` : r.issueReason ? `→ motif ${ISSUE_REASON[r.issueReason as keyof typeof ISSUE_REASON]?.label}` : "aucun changement"}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <Switch checked={r.enabled} ariaLabel="Règle active" onChange={(enabled) => setList(list.map((x, j) => (j === i ? { ...x, enabled } : x)))} id={`mp-en-${i}`} />
                <Button size="xs" variant="ghost" icon aria-label="Retirer la règle" onClick={() => setList(list.filter((_, j) => j !== i))}>
                  <Trash2 size={13} />
                </Button>
              </span>
            </li>
          ))}
        </ul>
        <Field label="Raison du changement" htmlFor="mp-note">
          <Input id="mp-note" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Drawer>
  );
}

