import "server-only";
import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { getDb, type DbOrTx } from "../db/client";
import {
  packItems,
  packTranslations,
  packs,
  productImages,
  productVariants,
  products,
  variantTranslations,
} from "../db/schema";
import { likeEscape, MAX_LINE_QTY } from "./catalog";
import type { Localized, PackDTO, PackItemDTO, PackListDTO } from "@/lib/api-types";

/*
 * Packs: fixed bundles of specific variants sold at one fixed price.
 * Public reads live here; admin management is in admin-packs.ts.
 */

const PLACEHOLDER_IMAGE = "/products/p1.jpg";

export const PACK_SORTS = ["featured", "price-asc", "price-desc", "newest", "name"] as const;
export type PackSortKey = (typeof PACK_SORTS)[number];

/**
 * Spreads one pack's price over its components, proportionally to their list
 * prices (integers; the rounding remainder goes to the most expensive line so
 * the parts always add up to exactly `packPrice`). Pure — used at checkout.
 * `lineList[i]` = unitPrice × qty of component i for ONE pack.
 */
export function allocatePackPrice(packPrice: number, lineList: number[]): number[] {
  if (lineList.length === 0) return [];
  const total = lineList.reduce((s, x) => s + x, 0);
  if (total <= 0) {
    // all components free: split evenly, remainder on the first
    const base = Math.floor(packPrice / lineList.length);
    return lineList.map((_, i) => (i === 0 ? packPrice - base * (lineList.length - 1) : base));
  }
  const out = lineList.map((l) => Math.floor((packPrice * l) / total));
  const rest = packPrice - out.reduce((s, x) => s + x, 0);
  const top = lineList.indexOf(Math.max(...lineList));
  out[top] += rest;
  return out;
}

type PackRow = typeof packs.$inferSelect;

/** Batch-loads titles, components, images and stock for a set of packs (5 queries total). */
export async function hydratePacks(d: DbOrTx, rows: PackRow[]): Promise<PackDTO[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [trs, comps] = await Promise.all([
    d.select().from(packTranslations).where(inArray(packTranslations.packId, ids)),
    d
      .select({
        packId: packItems.packId,
        qty: packItems.qty,
        position: packItems.position,
        variantId: productVariants.id,
        price: productVariants.price,
        stock: productVariants.stock,
        variantActive: productVariants.isActive,
        code: productVariants.code,
        productId: products.id,
        slug: products.slug,
        name: products.name,
        productStatus: products.status,
      })
      .from(packItems)
      .innerJoin(productVariants, eq(productVariants.id, packItems.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(inArray(packItems.packId, ids))
      .orderBy(asc(packItems.position), asc(packItems.id)),
  ]);
  const productIds = [...new Set(comps.map((c) => c.productId))];
  const variantIds = [...new Set(comps.map((c) => c.variantId))];
  const [imgs, labels] = await Promise.all([
    productIds.length ? d.select().from(productImages).where(inArray(productImages.productId, productIds)).orderBy(asc(productImages.position)) : [],
    variantIds.length ? d.select().from(variantTranslations).where(inArray(variantTranslations.variantId, variantIds)) : [],
  ]);

  return rows.map((p) => {
    const t = trs.filter((x) => x.packId === p.id);
    const fr = t.find((x) => x.locale === "fr");
    const ar = t.find((x) => x.locale === "ar");
    const title: Localized = { fr: fr?.title ?? p.slug, ar: ar?.title || fr?.title || p.slug };
    const description: Localized = { fr: fr?.description ?? "", ar: ar?.description || fr?.description || "" };

    const items: PackItemDTO[] = comps
      .filter((c) => c.packId === p.id)
      .map((c) => {
        const l = labels.filter((x) => x.variantId === c.variantId);
        const lfr = l.find((x) => x.locale === "fr")?.label ?? c.code;
        return {
          variantId: c.variantId,
          slug: c.slug,
          name: c.name,
          image: imgs.find((i) => i.productId === c.productId)?.url ?? PLACEHOLDER_IMAGE,
          variantLabel: { fr: lfr, ar: l.find((x) => x.locale === "ar")?.label ?? lfr },
          qty: c.qty,
          unitPrice: c.price,
          available: c.productStatus === "active" && c.variantActive && c.stock >= c.qty,
        };
      });
    // purchasable packs = the tightest component (stock / units-per-pack), 0 if any is not sellable
    const maxQty = comps.length
      ? Math.max(
          0,
          Math.min(
            MAX_LINE_QTY,
            ...comps
              .filter((c) => c.packId === p.id)
              .map((c) => (c.productStatus === "active" && c.variantActive ? Math.floor(c.stock / c.qty) : 0)),
          ),
        )
      : 0;
    const originalPrice = items.reduce((s, i) => s + i.unitPrice * i.qty, 0);
    const savings = Math.max(0, originalPrice - p.price);
    const images = [...new Set(items.map((i) => i.image))];
    return {
      id: p.id,
      slug: p.slug,
      title,
      description,
      price: p.price,
      originalPrice,
      savings,
      savingsPct: originalPrice > 0 && savings > 0 ? Math.round((savings / originalPrice) * 100) : 0,
      image: images[0] ?? PLACEHOLDER_IMAGE,
      images,
      items,
      featured: p.isFeatured,
      inStock: maxQty > 0,
      maxQty,
    };
  });
}

const titleFr = sql`(select pt.title from pack_translations pt where pt.pack_id = ${packs.id} and pt.locale = 'fr')`;

const ORDER_BY: Record<PackSortKey, SQL[]> = {
  featured: [desc(packs.isFeatured), asc(packs.position), asc(packs.slug)],
  "price-asc": [asc(packs.price), asc(packs.slug)],
  "price-desc": [desc(packs.price), asc(packs.slug)],
  newest: [desc(packs.createdAt)],
  name: [sql`${titleFr} asc`, asc(packs.slug)],
};

export interface PackListQuery {
  q?: string | null;
  sort?: PackSortKey;
  page?: number;
  pageSize?: number;
  /** only packs that contain this product */
  productSlug?: string | null;
}

export async function listPacks(query: PackListQuery, db?: DbOrTx, maxPageSize = 96): Promise<PackListDTO> {
  const d = db ?? (await getDb());
  const page = Math.max(1, query.page ?? 1);
  const pageSize = Math.min(maxPageSize, Math.max(1, query.pageSize ?? 24));
  const conds: SQL[] = [eq(packs.status, "active")];
  if (query.q && query.q.trim()) {
    const pattern = `%${likeEscape(query.q.trim().slice(0, 100))}%`;
    conds.push(sql`(
      ${packs.slug} ilike ${pattern}
      or exists (select 1 from pack_translations pt where pt.pack_id = ${packs.id} and (pt.title ilike ${pattern} or pt.description ilike ${pattern}))
      or exists (select 1 from pack_items pi join product_variants v on v.id = pi.variant_id join products p on p.id = v.product_id where pi.pack_id = ${packs.id} and p.name ilike ${pattern})
    )`);
  }
  if (query.productSlug) {
    conds.push(sql`exists (select 1 from pack_items pi join product_variants v on v.id = pi.variant_id join products p on p.id = v.product_id where pi.pack_id = ${packs.id} and p.slug = ${query.productSlug})`);
  }
  const where = and(...conds);
  const [rows, [{ count }]] = await Promise.all([
    d
      .select()
      .from(packs)
      .where(where)
      .orderBy(...ORDER_BY[query.sort ?? "featured"])
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    d.select({ count: sql<number>`count(*)::int` }).from(packs).where(where),
  ]);
  return { items: await hydratePacks(d, rows), total: count, page, pageSize };
}

export async function getPackBySlug(slug: string, opts: { includeInactive?: boolean } = {}, db?: DbOrTx): Promise<PackDTO | null> {
  const d = db ?? (await getDb());
  const conds: SQL[] = [eq(packs.slug, slug)];
  if (!opts.includeInactive) conds.push(eq(packs.status, "active"));
  const rows = await d.select().from(packs).where(and(...conds)).limit(1);
  const [dto] = await hydratePacks(d, rows);
  return dto ?? null;
}

/** Home rail: featured packs first, then the rest by position. */
export async function homePacks(limit = 8, db?: DbOrTx): Promise<PackDTO[]> {
  return (await listPacks({ sort: "featured", pageSize: limit }, db)).items;
}

export async function packsForProduct(productSlug: string, limit = 8, db?: DbOrTx): Promise<PackDTO[]> {
  return (await listPacks({ sort: "featured", pageSize: limit, productSlug }, db)).items;
}

/** Other packs for the pack detail page. */
export async function relatedPacks(packId: string, limit = 6, db?: DbOrTx): Promise<PackDTO[]> {
  const list = await listPacks({ sort: "featured", pageSize: limit + 1 }, db);
  return list.items.filter((p) => p.id !== packId).slice(0, limit);
}
