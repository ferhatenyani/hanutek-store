"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ExternalLink, MoreHorizontal, PackageSearch, Plus, RotateCw, TriangleAlert, X } from "lucide-react";
import { ApiError, adminApi, errorMessage, frenchFields, invalidate, useApi, withQuery } from "../lib/client";
import { dzd, fmtFull, num, slugify } from "../lib/format";
import { PRODUCT_STATUS } from "../lib/meta";
import type { InventoryResponse, InventoryRow, PackAdminItem, PackDetail } from "../lib/types";
import { Badge, Button, Card, CardHeader, ErrorState, Field, Input, Mono, PageHeader, Skeleton, Switch, Textarea, Thumb } from "../ui/core";
import { Menu, Select, Tabs, useConfirm, useToast } from "../ui/overlay";
import { useSession } from "../shell/session";

type Locale = "fr" | "ar";
interface ItemForm {
  variantId: string;
  qty: string;
  productName: string;
  productSlug: string;
  label: string;
  sku: string;
  unitPrice: number;
  stock: number;
  isActive: boolean;
  productStatus: string;
  image: string | null;
}
interface Form {
  slug: string;
  status: "draft" | "active" | "archived";
  isFeatured: boolean;
  position: string;
  price: string;
  copy: Record<Locale, { title: string; description: string }>;
  items: ItemForm[];
}

const blank = (): Form => ({
  slug: "",
  status: "draft",
  isFeatured: false,
  position: "0",
  price: "",
  copy: { fr: { title: "", description: "" }, ar: { title: "", description: "" } },
  items: [],
});

const fromAdminItem = (i: PackAdminItem): ItemForm => ({
  variantId: i.variantId,
  qty: String(i.qty),
  productName: i.productName,
  productSlug: i.productSlug,
  label: i.label,
  sku: i.sku,
  unitPrice: i.unitPrice,
  stock: i.stock,
  isActive: i.isActive,
  productStatus: i.productStatus,
  image: i.image,
});

function fromPack(p: PackDetail, duplicate = false): Form {
  return {
    slug: duplicate ? `${p.slug}-copy` : p.slug,
    status: duplicate ? "draft" : p.status,
    isFeatured: p.featured,
    position: String(p.position),
    price: String(p.price),
    copy: {
      fr: { title: duplicate ? `${p.translations.fr?.title ?? ""} (copie)` : (p.translations.fr?.title ?? ""), description: p.translations.fr?.description ?? "" },
      ar: { title: p.translations.ar?.title ?? "", description: p.translations.ar?.description ?? "" },
    },
    items: p.adminItems.map(fromAdminItem),
  };
}

const qtyOf = (i: ItemForm) => Math.max(1, Math.min(20, Math.floor(Number(i.qty)) || 1));

function validate(f: Form): Record<string, string> {
  const e: Record<string, string> = {};
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(f.slug)) e.slug = "Minuscules, chiffres et tirets uniquement";
  if (!f.copy.fr.title.trim()) e["translations.fr.title"] = "Le titre est obligatoire";
  if (f.copy.ar.description.trim() && !f.copy.ar.title.trim()) e["translations.ar.title"] = "Obligatoire si un texte arabe est saisi";
  if (f.price === "" || !Number.isInteger(Number(f.price)) || Number(f.price) < 0) e.price = "Prix en DA (nombre entier)";
  if (!f.items.length) e.items = "Ajoutez au moins un produit";
  f.items.forEach((i, idx) => {
    const n = Number(i.qty);
    if (!Number.isInteger(n) || n < 1 || n > 20) e[`items.${idx}.qty`] = "1 à 20";
  });
  return e;
}

function toPayload(f: Form) {
  const copy = (c: { title: string; description: string }) => ({ title: c.title.trim(), description: c.description.trim() });
  const ar = f.copy.ar.title.trim() ? copy(f.copy.ar) : undefined;
  return {
    slug: f.slug,
    status: f.status,
    isFeatured: f.isFeatured,
    position: Number(f.position) || 0,
    price: Number(f.price),
    translations: { fr: copy(f.copy.fr), ...(ar ? { ar } : {}) },
    items: f.items.map((i) => ({ variantId: i.variantId, qty: qtyOf(i) })),
  };
}

function useDebounced<T>(value: T, ms = 250) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Search the catalogue's variants and add them to the pack. */
function VariantPicker({ taken, onAdd }: { taken: Set<string>; onAdd: (row: InventoryRow) => void }) {
  const [term, setTerm] = useState("");
  const search = useDebounced(term.trim());
  const q = useApi<InventoryResponse>(withQuery("/admin/inventory", { search, pageSize: 8, sort: "name", dir: "asc" }));
  return (
    <div className="rounded-lg border border-ad-border">
      <div className="p-3">
        <Input aria-label="Rechercher un produit à ajouter" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Rechercher un produit, une option ou un SKU…" />
      </div>
      <ul className="max-h-72 divide-y divide-ad-border overflow-y-auto border-t border-ad-border">
        {(q.data?.items ?? []).map((r) => {
          const already = taken.has(r.variantId);
          return (
            <li key={r.variantId} className="flex items-center gap-3 px-3 py-2">
              <Thumb src={r.image} size={32} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium" data-user-content>{r.productName}</p>
                <p className="truncate text-xs text-ad-muted">
                  <span data-user-content>{r.label ?? r.code}</span> · <Mono className="text-[11.5px]">{r.sku}</Mono> · {num(r.stock)} en stock
                  {r.productStatus !== "active" && " · " + (PRODUCT_STATUS[r.productStatus]?.label ?? r.productStatus)}
                </p>
              </div>
              <span className="tnum shrink-0 text-[13px] text-ad-muted">{dzd(r.price)}</span>
              <Button size="sm" disabled={already || !r.isActive} onClick={() => onAdd(r)}>
                {already ? "Ajouté" : <><Plus size={13} /> Ajouter</>}
              </Button>
            </li>
          );
        })}
        {q.data && q.data.items.length === 0 && <li className="px-3 py-6 text-center text-[13px] text-ad-muted">Aucun produit trouvé.</li>}
        {!q.data && <li className="px-3 py-6 text-center text-[13px] text-ad-muted">Chargement…</li>}
      </ul>
    </div>
  );
}

export function PackEditor({ id, duplicateOf }: { id?: string; duplicateOf?: string | null }) {
  const isNew = !id;
  const sourceId = id ?? duplicateOf ?? null;
  const key = sourceId ? `/admin/packs/${sourceId}` : null;
  const q = useApi<{ pack: PackDetail }>(key);
  const { can } = useSession();
  const writable = can("catalog:write");
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [form, setForm] = useState<Form | null>(isNew && !duplicateOf ? blank() : null);
  const [baseline, setBaseline] = useState<string>(isNew && !duplicateOf ? JSON.stringify(blank()) : "");
  const [loadedAt, setLoadedAt] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [locale, setLocale] = useState<Locale>("fr");
  const [saving, setSaving] = useState(false);
  const [stale, setStale] = useState(false);
  const [slugTouched, setSlugTouched] = useState(!isNew);
  const formRef = useRef<HTMLFormElement>(null);

  const pack = q.data?.pack;
  const dirty = form !== null && JSON.stringify(form) !== baseline;
  const seedFrom = useCallback(
    (p: PackDetail) => {
      const f = fromPack(p, Boolean(duplicateOf && isNew));
      setForm(f);
      setBaseline(JSON.stringify(f));
      setLoadedAt(p.updatedAt);
      setStale(false);
      setErrors({});
    },
    [duplicateOf, isNew],
  );
  useEffect(() => {
    if (!pack) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- seed editable copy from server data
    if (!form) return seedFrom(pack);
    if (isNew || !loadedAt || pack.updatedAt === loadedAt) return;
    if (!dirty) seedFrom(pack);
    else setStale(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pack]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const patch = useCallback((p: Partial<Form>) => setForm((f) => (f ? { ...f, ...p } : f)), []);
  const patchCopy = (l: Locale, p: Partial<Form["copy"][Locale]>) => setForm((f) => (f ? { ...f, copy: { ...f.copy, [l]: { ...f.copy[l], ...p } } } : f));
  const patchItem = (i: number, p: Partial<ItemForm>) => setForm((f) => (f ? { ...f, items: f.items.map((it, j) => (j === i ? { ...it, ...p } : it)) } : f));

  const save = useCallback(async () => {
    if (!form || saving) return;
    const e = validate(form);
    setErrors(e);
    if (Object.keys(e).length) {
      if (Object.keys(e).some((k) => k.startsWith("translations.ar"))) setLocale("ar");
      else if (Object.keys(e).some((k) => k.startsWith("translations.fr"))) setLocale("fr");
      toast.error("Vérifiez les champs en surbrillance");
      setTimeout(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 30);
      return;
    }
    setSaving(true);
    try {
      if (isNew) {
        const r = await adminApi<{ pack: PackDetail }>("/admin/packs", { method: "POST", body: toPayload(form) });
        invalidate("/admin/packs");
        setBaseline(JSON.stringify(form));
        toast.success("Pack créé", "Publiez-le quand il est prêt.");
        router.replace(`/admin/packs/${r.pack.id}`);
      } else {
        const r = await adminApi<{ pack: PackDetail }>(`/admin/packs/${id}`, { method: "PATCH", body: { ...toPayload(form), expectedUpdatedAt: loadedAt } });
        const f = fromPack(r.pack);
        setForm(f);
        setBaseline(JSON.stringify(f));
        setLoadedAt(r.pack.updatedAt);
        invalidate("/admin/packs");
        toast.success("Modifications enregistrées");
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === "CONFLICT" && err.reason === "stale") {
        setStale(true);
        toast.error("Quelqu’un d’autre a modifié ce pack", "Rechargez pour voir ses modifications. Les vôtres sont conservées jusqu’au rechargement.");
      } else if (err instanceof ApiError && err.fields) {
        setErrors(frenchFields(err.fields));
        toast.error("Enregistrement impossible", errorMessage(err));
      } else toast.error("Enregistrement impossible", errorMessage(err));
    } finally {
      setSaving(false);
    }
  }, [form, saving, isNew, id, loadedAt, router, toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (writable) void save();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [save, writable]);

  // Live pricing summary from the components currently in the form.
  const summary = useMemo(() => {
    const items = form?.items ?? [];
    const original = items.reduce((s, i) => s + i.unitPrice * qtyOf(i), 0);
    const price = Number(form?.price);
    const priceOk = form?.price !== "" && Number.isFinite(price);
    const savings = priceOk ? original - price : 0;
    const limits = items.map((i) => ({ item: i, packs: i.isActive && i.productStatus === "active" ? Math.floor(i.stock / qtyOf(i)) : 0 }));
    const maxPacks = limits.length ? Math.min(...limits.map((l) => l.packs)) : 0;
    const limiting = limits.length ? limits.find((l) => l.packs === maxPacks)?.item : undefined;
    return { original, price, priceOk, savings, pct: original > 0 && savings > 0 ? Math.round((savings / original) * 100) : 0, maxPacks, limiting };
  }, [form]);

  if (q.error && !pack) {
    return (
      <>
        <PageHeader title="Pack" back={{ href: "/admin/packs", label: "Packs" }} />
        <Card>
          <ErrorState error={q.error} onRetry={q.reload} />
        </Card>
      </>
    );
  }
  if (!form) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <Skeleton className="h-[480px]" />
          <Skeleton className="h-72" />
        </div>
      </div>
    );
  }

  const err = (k: string) => errors[k];
  const c = form.copy[locale];
  const rtl = locale === "ar";
  const taken = new Set(form.items.map((i) => i.variantId));
  const titleFr = form.copy.fr.title;

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <PageHeader
        back={{ href: "/admin/packs", label: "Packs" }}
        title={isNew ? (duplicateOf ? "Dupliquer le pack" : "Nouveau pack") : titleFr || "Sans titre"}
        meta={!isNew && pack && <Badge tone={PRODUCT_STATUS[pack.status].tone} dot>{PRODUCT_STATUS[pack.status].label}</Badge>}
        description={!isNew && pack ? `Dernière modification le ${fmtFull(pack.updatedAt)}` : "Choisissez les produits, fixez le prix du pack, puis publiez."}
        actions={
          <>
            {!isNew && pack && (
              <Menu
                label="Plus"
                items={[
                  { label: "Voir sur la boutique", icon: <ExternalLink size={14} />, disabled: pack.status !== "active", onSelect: () => window.open(`/packs/${pack.slug}`, "_blank", "noopener") },
                  ...(writable ? [{ label: "Dupliquer", onSelect: () => router.push(`/admin/packs/new?from=${pack.id}`) }] : []),
                  ...(writable && pack.status !== "archived"
                    ? [
                        { type: "separator" as const },
                        {
                          label: "Archiver le pack",
                          danger: true,
                          onSelect: async () => {
                            if (!(await confirm({ title: "Archiver ce pack ?", description: "Il disparaît de la boutique et des paniers ; l’historique des commandes est conservé.", confirmLabel: "Archiver", variant: "danger" }))) return;
                            try {
                              await adminApi(`/admin/packs/${pack.id}`, { method: "DELETE" });
                              invalidate("/admin/packs");
                              toast.success("Pack archivé");
                              setStale(true);
                              void q.reload();
                            } catch (e) {
                              toast.error("Archivage impossible", errorMessage(e));
                            }
                          },
                        },
                      ]
                    : []),
                ]}
                trigger={(p) => (
                  <Button {...p} icon aria-label="Plus d’actions">
                    <MoreHorizontal size={16} />
                  </Button>
                )}
              />
            )}
            {writable && (
              <>
                {dirty && !isNew && (
                  <Button
                    onClick={() => {
                      setForm(JSON.parse(baseline));
                      setErrors({});
                    }}
                  >
                    Abandonner
                  </Button>
                )}
                <Button type="submit" variant="primary" loading={saving} disabled={!dirty && !isNew}>
                  {isNew ? "Créer le pack" : "Enregistrer les modifications"}
                </Button>
              </>
            )}
          </>
        }
      />

      {stale && (
        <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-ad-amber/30 bg-ad-amber-soft px-4 py-3 text-[13px] text-ad-amber">
          <span>Ce pack a été modifié par quelqu’un d’autre depuis son ouverture. Enregistrer écraserait ses modifications.</span>
          <Button
            size="sm"
            onClick={async () => {
              try {
                const latest = await adminApi<{ pack: PackDetail }>(key!);
                seedFrom(latest.pack);
                invalidate(key!);
              } catch (e) {
                toast.error("Rechargement impossible", errorMessage(e));
              }
            }}
          >
            <RotateCw size={13} /> Recharger la dernière version
          </Button>
        </div>
      )}

      <fieldset disabled={!writable} className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="min-w-0 space-y-4">
          <Card padded={false}>
            <div className="flex items-center justify-between gap-3 px-4 pt-3 sm:px-5">
              <h2 className="text-sm font-semibold">Présentation</h2>
              <Tabs
                value={locale}
                onChange={setLocale}
                className="border-b-0"
                tabs={[
                  { value: "fr", label: <span>Français{err("translations.fr.title") && <span className="ms-1 text-ad-red">•</span>}</span> },
                  { value: "ar", label: <span>Arabe{err("translations.ar.title") && <span className="ms-1 text-ad-red">•</span>}</span> },
                ]}
              />
            </div>
            <div className="space-y-4 border-t border-ad-border p-4 sm:p-5" dir={rtl ? "rtl" : "ltr"} lang={locale}>
              {rtl && <p className="text-xs text-ad-faint" dir="ltr">Facultatif. Sans texte arabe, la boutique affiche le texte français.</p>}
              <Field label={rtl ? "Titre (arabe)" : "Titre"} htmlFor={`k-title-${locale}`} error={err(`translations.${locale}.title`)}>
                <Input
                  id={`k-title-${locale}`}
                  value={c.title}
                  maxLength={120}
                  invalid={Boolean(err(`translations.${locale}.title`))}
                  placeholder={rtl ? "" : "ex. Pack Sécurité Route"}
                  onChange={(e) => {
                    patchCopy(locale, { title: e.target.value });
                    if (locale === "fr" && !slugTouched) patch({ slug: slugify(e.target.value) });
                  }}
                />
              </Field>
              <Field label={rtl ? "Description (arabe)" : "Description"} htmlFor={`k-desc-${locale}`} optional>
                <Textarea id={`k-desc-${locale}`} rows={4} maxLength={2000} value={c.description} onChange={(e) => patchCopy(locale, { description: e.target.value })} />
              </Field>
              {!rtl && (
                <Field label="Identifiant d’URL" htmlFor="k-slug" error={err("slug")} hint={`/packs/${form.slug || "…"}`}>
                  <Input
                    id="k-slug"
                    value={form.slug}
                    invalid={Boolean(err("slug"))}
                    maxLength={120}
                    onChange={(e) => {
                      setSlugTouched(true);
                      patch({ slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, "-") });
                    }}
                  />
                </Field>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader title="Contenu du pack" description="Les produits (et l’option exacte) qui composent le pack, avec la quantité pour un pack." />
            {err("items") && <p role="alert" className="mb-3 text-[13px] text-ad-red">{err("items")}</p>}
            {form.items.length === 0 ? (
              <div className="mb-4 flex items-center gap-3 rounded-lg border border-dashed border-ad-border p-4 text-[13px] text-ad-muted">
                <PackageSearch size={18} aria-hidden /> Aucun produit pour le moment. Recherchez-en un ci-dessous.
              </div>
            ) : (
              <ul className="mb-4 divide-y divide-ad-border rounded-lg border border-ad-border" data-testid="pack-items">
                {form.items.map((it, i) => {
                  const out = !it.isActive || it.productStatus !== "active" || it.stock < qtyOf(it);
                  return (
                    <li key={it.variantId} className="flex flex-wrap items-center gap-3 px-3 py-2.5">
                      <Thumb src={it.image} size={40} />
                      <div className="min-w-0 flex-1 basis-48">
                        <p className="truncate text-[13px] font-medium" data-user-content>{it.productName}</p>
                        <p className="truncate text-xs text-ad-muted">
                          <span data-user-content>{it.label}</span> · <Mono className="text-[11.5px]">{it.sku}</Mono>
                        </p>
                        {out && (
                          <p className="mt-0.5 flex items-center gap-1 text-xs font-medium text-ad-red">
                            <TriangleAlert size={12} aria-hidden />
                            {!it.isActive || it.productStatus !== "active" ? "Produit ou option indisponible" : `Stock insuffisant (${num(it.stock)})`}
                          </p>
                        )}
                      </div>
                      <span className="tnum shrink-0 text-xs text-ad-muted">{dzd(it.unitPrice)}</span>
                      <Field label={undefined} error={err(`items.${i}.qty`)}>
                        <Input
                          aria-label={`Quantité de ${it.productName} dans le pack`}
                          inputMode="numeric"
                          className="w-16 text-center"
                          value={it.qty}
                          invalid={Boolean(err(`items.${i}.qty`))}
                          onChange={(e) => patchItem(i, { qty: e.target.value.replace(/\D/g, "").slice(0, 2) })}
                        />
                      </Field>
                      <span className="tnum w-24 shrink-0 text-end text-[13px] font-medium">{dzd(it.unitPrice * qtyOf(it))}</span>
                      <Button variant="ghost" icon aria-label={`Retirer ${it.productName} du pack`} onClick={() => patch({ items: form.items.filter((_, j) => j !== i) })}>
                        <X size={14} />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            )}
            {writable && form.items.length < 12 && (
              <VariantPicker
                taken={taken}
                onAdd={(r) =>
                  patch({
                    items: [
                      ...form.items,
                      {
                        variantId: r.variantId,
                        qty: "1",
                        productName: r.productName,
                        productSlug: r.productSlug,
                        label: r.label ?? r.code,
                        sku: r.sku,
                        unitPrice: r.price,
                        stock: r.stock,
                        isActive: r.isActive,
                        productStatus: r.productStatus,
                        image: r.image,
                      },
                    ],
                  })
                }
              />
            )}
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader title="Statut" />
            <Select
              ariaLabel="Statut du pack"
              value={form.status}
              onChange={(v) => patch({ status: v })}
              options={[
                { value: "active", label: "Actif", hint: "Visible sur la boutique" },
                { value: "draft", label: "Brouillon", hint: "Masqué" },
                { value: "archived", label: "Archivé", hint: "Masqué" },
              ]}
            />
            <div className="mt-4 space-y-3">
              <Switch checked={form.isFeatured} onChange={(v) => patch({ isFeatured: v })} label="Mis en avant" description="Affiché en premier dans le carrousel d’accueil" />
              <Field label="Position de tri" htmlFor="k-position" hint="Les plus petits nombres apparaissent en premier.">
                <Input id="k-position" inputMode="numeric" value={form.position} onChange={(e) => patch({ position: e.target.value.replace(/\D/g, "").slice(0, 6) })} />
              </Field>
            </div>
          </Card>

          <Card>
            <CardHeader title="Prix" />
            <Field label="Prix du pack (DA)" htmlFor="k-price" error={err("price")}>
              <Input id="k-price" inputMode="numeric" value={form.price} invalid={Boolean(err("price"))} onChange={(e) => patch({ price: e.target.value.replace(/\D/g, "").slice(0, 9) })} placeholder="ex. 18500" />
            </Field>
            <dl className="mt-4 space-y-2 text-[13px]" data-testid="pack-summary">
              <div className="flex justify-between">
                <dt className="text-ad-muted">Prix des produits séparés</dt>
                <dd className="tnum">{dzd(summary.original)}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-ad-muted">Économie client</dt>
                <dd className={summary.savings > 0 ? "tnum font-medium text-ad-green" : "tnum text-ad-faint"}>
                  {summary.priceOk && form.items.length ? `${dzd(Math.max(0, summary.savings))}${summary.pct ? ` (−${summary.pct} %)` : ""}` : "—"}
                </dd>
              </div>
            </dl>
            {summary.priceOk && form.items.length > 0 && summary.savings <= 0 && (
              <p role="status" className="mt-3 flex gap-2 rounded-md bg-ad-amber-soft p-2.5 text-xs text-ad-amber">
                <TriangleAlert size={14} className="mt-px shrink-0" aria-hidden />
                {summary.savings === 0 ? "Le pack coûte autant que les produits séparés : aucune économie ne sera affichée." : "Le pack coûte plus cher que les produits séparés."}
              </p>
            )}
          </Card>

          <Card>
            <CardHeader title="Disponibilité" />
            {form.items.length === 0 ? (
              <p className="text-[13px] text-ad-muted">Ajoutez des produits pour voir combien de packs sont réalisables.</p>
            ) : (
              <p className="text-[13px]" data-testid="pack-availability">
                <span className={summary.maxPacks > 0 ? "font-semibold" : "font-semibold text-ad-red"}>{num(summary.maxPacks)} pack{summary.maxPacks === 1 ? "" : "s"}</span>{" "}
                <span className="text-ad-muted">réalisable{summary.maxPacks === 1 ? "" : "s"} avec le stock actuel.</span>
                {summary.limiting && summary.maxPacks < 10 && (
                  <span className="mt-1 block text-xs text-ad-muted">
                    Limité par <span data-user-content>{summary.limiting.productName}</span>.
                  </span>
                )}
              </p>
            )}
            {!isNew && pack && (
              <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-ad-border pt-3 text-[13px]">
                <div>
                  <dt className="text-ad-muted">Vendus</dt>
                  <dd className="tnum text-base font-semibold">{num(pack.sold)}</dd>
                </div>
                <div>
                  <dt className="text-ad-muted">Créé le</dt>
                  <dd>{fmtFull(pack.createdAt)}</dd>
                </div>
              </dl>
            )}
          </Card>
        </div>
      </fieldset>
    </form>
  );
}
