"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Archive, Copy, ExternalLink, PackagePlus, Pencil, Plus, TriangleAlert } from "lucide-react";
import { adminApi, errorMessage, invalidate, useApi, withQuery } from "../lib/client";
import { ago, dzd, num } from "../lib/format";
import { PRODUCT_STATUS } from "../lib/meta";
import type { Paged, PackRow } from "../lib/types";
import { useUrlState } from "../data/state";
import { DataTable, Pagination, SelectionBar, nextSort, useColumns, type Column, type Sort } from "../data/table";
import { ResetFilters, SearchBox, Toolbar } from "../data/toolbar";
import { Badge, Button, Card, EmptyState, LinkButton, PageHeader, Thumb } from "../ui/core";
import { Menu, Tabs, useConfirm, useToast } from "../ui/overlay";
import { useSession } from "../shell/session";

export function PacksPage() {
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const { can } = useSession();
  const { state, set, reset, activeCount } = useUrlState({ status: "", search: "", sort: "updated", dir: "desc", page: "1", pageSize: "25" });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const q = useApi<Paged<PackRow>>(withQuery("/admin/packs", state));
  const sort: Sort = { key: state.sort, dir: state.dir as Sort["dir"] };
  const writable = can("catalog:write");

  const columns = useMemo<Column<PackRow>[]>(
    () => [
      {
        id: "pack",
        header: "Pack",
        primary: true,
        hideable: false,
        sortKey: "name",
        cell: (p) => (
          <span className="flex min-w-0 items-center gap-3">
            <Thumb src={p.image} size={36} />
            <span className="min-w-0">
              <span className="block truncate font-medium text-ad-fg">{p.title}</span>
              <span className="block truncate text-xs text-ad-muted">
                {p.itemCount} produit{p.itemCount === 1 ? "" : "s"}
                {p.isFeatured ? " · Mis en avant" : ""}
              </span>
            </span>
          </span>
        ),
      },
      { id: "status", header: "Statut", mobile: true, width: "110px", cell: (p) => <Badge tone={PRODUCT_STATUS[p.status].tone} dot>{PRODUCT_STATUS[p.status].label}</Badge> },
      {
        id: "availability",
        header: "Disponibilité",
        width: "150px",
        cell: (p) =>
          p.broken ? (
            <Badge tone="red">
              <TriangleAlert size={11} aria-hidden /> Indisponible
            </Badge>
          ) : p.status === "active" ? (
            <span className="text-ad-muted">{num(p.available)} pack{p.available === 1 ? "" : "s"} possible{p.available === 1 ? "" : "s"}</span>
          ) : (
            <span className="text-ad-faint">—</span>
          ),
      },
      {
        id: "price",
        header: "Prix du pack",
        sortKey: "price",
        align: "end",
        mobile: true,
        width: "170px",
        cell: (p) => (
          <span className="whitespace-nowrap">
            {dzd(p.price)}
            {p.savingsPct > 0 ? (
              <Badge tone="green" className="ms-1.5">−{p.savingsPct} %</Badge>
            ) : (
              <Badge tone="amber" className="ms-1.5">Sans économie</Badge>
            )}
          </span>
        ),
      },
      { id: "sold", header: "Vendus", sortKey: "sold", align: "end", width: "100px", cell: (p) => <span className={p.sold ? undefined : "text-ad-faint"}>{num(p.sold)}</span> },
      { id: "revenue", header: "Chiffre d’affaires", align: "end", width: "150px", cell: (p) => <span className={p.revenue ? "whitespace-nowrap" : "text-ad-faint"}>{p.revenue ? dzd(p.revenue) : "—"}</span> },
      { id: "updated", header: "Modifié", sortKey: "updated", align: "end", width: "130px", cell: (p) => <span className="whitespace-nowrap text-ad-muted">{ago(p.updatedAt)}</span> },
    ],
    [],
  );
  const cols = useColumns("packs", columns);
  const onSort = (key: string) => {
    const n = nextSort(sort, key, key === "name" ? "asc" : "desc");
    set({ sort: n.key, dir: n.dir });
  };
  const setSearch = useCallback((v: string) => set({ search: v }), [set]);

  const bulk = async (patch: Record<string, unknown>, label: string, ids = [...selected]) => {
    try {
      const r = await adminApi<{ updated: number }>("/admin/packs/bulk", { method: "POST", body: { ids, patch } });
      invalidate("/admin/packs");
      toast.success(`${label} · ${r.updated} pack${r.updated === 1 ? "" : "s"}`);
      setSelected(new Set());
    } catch (err) {
      toast.error("Échec de la modification groupée", errorMessage(err));
    }
  };

  const archiveOne = async (p: PackRow) => {
    if (!(await confirm({ title: `Archiver ${p.title} ?`, description: "Il disparaît de la boutique et des paniers. L’historique des commandes est conservé et vous pouvez le réactiver à tout moment.", confirmLabel: "Archiver", variant: "danger" }))) return;
    try {
      await adminApi(`/admin/packs/${p.id}`, { method: "DELETE" });
      invalidate("/admin/packs");
      toast("Pack archivé", { action: { label: "Annuler", onClick: () => void bulk({ status: p.status }, "Restauré", [p.id]) } });
    } catch (err) {
      toast.error("Archivage impossible", errorMessage(err));
    }
  };

  const filtered = Boolean(activeCount || state.search || state.status);
  return (
    <>
      <PageHeader
        title="Packs"
        description="Des ensembles de produits vendus à un prix fixe. À la commande, chaque pack est décomposé en lignes de produits : stock, rentabilité et suivi restent exacts."
        actions={
          writable && (
            <LinkButton href="/admin/packs/new" variant="primary">
              <Plus size={15} /> Nouveau pack
            </LinkButton>
          )
        }
      />
      <Card padded={false}>
        <div className="px-4 pt-1">
          <Tabs
            value={state.status}
            onChange={(v) => set({ status: v })}
            tabs={[
              { value: "", label: "Tous" },
              { value: "active", label: "Actifs" },
              { value: "draft", label: "Brouillons" },
              { value: "archived", label: "Archivés" },
            ]}
          />
        </div>
        {selected.size > 0 && writable ? (
          <SelectionBar count={selected.size} onClear={() => setSelected(new Set())} totalOnPage={q.data?.items.length}>
            <Button size="sm" onClick={() => bulk({ status: "active" }, "Publiés")}>
              Publier
            </Button>
            <Button size="sm" onClick={() => bulk({ status: "draft" }, "Passés en brouillon")}>
              Passer en brouillon
            </Button>
            <Menu
              label="Autres actions groupées"
              items={[
                { label: "Mettre en avant", onSelect: () => void bulk({ isFeatured: true }, "Mis en avant") },
                { label: "Retirer de la mise en avant", onSelect: () => void bulk({ isFeatured: false }, "Mis à jour") },
                { type: "separator" },
                {
                  label: "Archiver",
                  danger: true,
                  icon: <Archive size={14} />,
                  onSelect: async () => {
                    if (await confirm({ title: `Archiver ${selected.size} packs ?`, description: "Ils disparaissent de la boutique. Vous pourrez les réactiver plus tard.", confirmLabel: "Archiver", variant: "danger" }))
                      void bulk({ status: "archived" }, "Archivés");
                  },
                },
              ]}
              trigger={(p) => (
                <Button {...p} size="sm">
                  Plus…
                </Button>
              )}
            />
          </SelectionBar>
        ) : (
          <Toolbar>
            <SearchBox value={state.search} onChange={setSearch} placeholder="Titre, identifiant, produit ou SKU…" label="Rechercher des packs" />
            <ResetFilters count={activeCount + (state.search ? 1 : 0)} onReset={reset} />
            <div className="ms-auto flex items-center gap-2">{cols.menu}</div>
          </Toolbar>
        )}
        <DataTable
          label="Packs"
          rows={q.data?.items}
          rowId={(p) => p.id}
          columns={cols.visible}
          loading={q.loading}
          stale={q.stale}
          error={q.error}
          onRetry={q.reload}
          sort={sort}
          onSort={onSort}
          selected={writable ? selected : undefined}
          onSelectedChange={writable ? setSelected : undefined}
          rowHref={(p) => `/admin/packs/${p.id}`}
          rowActions={(p) => [
            { label: writable ? "Modifier" : "Consulter", icon: <Pencil size={14} />, onSelect: () => router.push(`/admin/packs/${p.id}`) },
            { label: "Voir sur la boutique", icon: <ExternalLink size={14} />, disabled: p.status !== "active", onSelect: () => window.open(`/packs/${p.slug}`, "_blank", "noopener") },
            ...(writable ? [{ label: "Dupliquer", icon: <Copy size={14} />, onSelect: () => router.push(`/admin/packs/new?from=${p.id}`) }] : []),
            ...(writable && p.status !== "archived" ? [{ type: "separator" as const }, { label: "Archiver", danger: true, icon: <Archive size={14} />, onSelect: () => void archiveOne(p) }] : []),
          ]}
          empty={
            <EmptyState
              icon={<PackagePlus size={18} />}
              title={filtered ? "Aucun pack ne correspond à ces filtres" : "Aucun pack pour le moment"}
              description={filtered ? "Essayez une autre recherche ou effacez les filtres." : "Regroupez des produits à un prix avantageux pour augmenter le panier moyen."}
              action={filtered ? <Button size="sm" onClick={reset}>Effacer les filtres</Button> : writable ? <LinkButton size="sm" variant="primary" href="/admin/packs/new">Nouveau pack</LinkButton> : undefined}
            />
          }
        />
        <Pagination page={Number(state.page)} pageSize={Number(state.pageSize)} total={q.data?.total} onPage={(p) => set({ page: String(p) }, { keepPage: true })} onPageSize={(s) => set({ pageSize: String(s) })} />
      </Card>
    </>
  );
}
