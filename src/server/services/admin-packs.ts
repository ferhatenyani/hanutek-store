import "server-only";
import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { getDb, type DbOrTx, type Tx } from "../db/client";
import { packItems, packTranslations, packs, productImages, productVariants, products, variantTranslations } from "../db/schema";
import { AppError } from "../lib/errors";
import { audit, type AuditActor } from "./audit";
import { mapUnique } from "./admin-catalog";
import { likeEscape } from "./catalog";
import { hydratePacks } from "./packs";
import type { Locale } from "@/lib/api-types";

/*
 * Admin pack management. Every mutation runs in a transaction and writes an
 * audit entry. A pack's components are replaced wholesale on update.
 */

export interface PackInput {
  slug: string;
  status?: "draft" | "active" | "archived";
  isFeatured?: boolean;
  position?: number;
  price: number;
  translations: Partial<Record<Locale, { title: string; description?: string }>> & { fr: { title: string; description?: string } };
  items: { variantId: string; qty: number }[];
}

export type PackSort = "updated" | "created" | "name" | "price" | "sold";
export interface AdminPackQuery {
  search?: string;
  status?: "draft" | "active" | "archived";
  sort?: PackSort;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

/** Packs counted as sold: every order that is not cancelled or returned. */
const SOLD_STATUS = sql`o.status not in ('cancelled', 'returned')`;
const soldUnitsSql = sql<number>`coalesce((select sum(x.pack_qty) from (select max(oi.pack_qty) as pack_qty from order_items oi join orders o on o.id = oi.order_id where oi.pack_id = "packs"."id" and ${SOLD_STATUS} group by oi.order_id) x), 0)::int`;

export async function adminListPacks(q: AdminPackQuery) {
  const db = await getDb();
  const page = Math.max(1, q.page ?? 1);
  const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 25));
  const conds: SQL[] = [];
  if (q.status) conds.push(eq(packs.status, q.status));
  if (q.search) {
    const pattern = `%${likeEscape(q.search)}%`;
    conds.push(
      or(
        ilike(packs.slug, pattern),
        sql`exists (select 1 from pack_translations pt where pt.pack_id = "packs"."id" and pt.title ilike ${pattern})`,
        sql`exists (select 1 from pack_items pi join product_variants v on v.id = pi.variant_id join products p on p.id = v.product_id where pi.pack_id = "packs"."id" and (p.name ilike ${pattern} or v.sku ilike ${pattern}))`,
      )!,
    );
  }
  const where = conds.length ? and(...conds) : undefined;
  const titleFr = sql`(select pt.title from pack_translations pt where pt.pack_id = "packs"."id" and pt.locale = 'fr')`;
  const sortCol = { updated: packs.updatedAt, created: packs.createdAt, name: titleFr, price: packs.price, sold: soldUnitsSql }[q.sort ?? "updated"];
  const order = (q.dir ?? (q.sort === "name" ? "asc" : "desc")) === "asc" ? asc(sortCol) : desc(sortCol);
  const [rows, [{ total }]] = await Promise.all([
    db.select().from(packs).where(where).orderBy(order, asc(packs.id)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ total: sql<number>`count(*)::int` }).from(packs).where(where),
  ]);
  const [dtos, stats] = await Promise.all([
    hydratePacks(db, rows),
    rows.length
      ? db.execute(sql`
          select oi.pack_id as "packId",
                 sum(oi.line_total)::int as revenue,
                 (select sum(m.pack_qty) from (select max(oi2.pack_qty) as pack_qty from order_items oi2 join orders o2 on o2.id = oi2.order_id
                    where oi2.pack_id = oi.pack_id and o2.status not in ('cancelled', 'returned') group by oi2.order_id) m)::int as units
          from order_items oi join orders o on o.id = oi.order_id
          where oi.pack_id in (${sql.join(rows.map((r) => sql`${r.id}`), sql`, `)}) and ${SOLD_STATUS}
          group by oi.pack_id`)
      : { rows: [] as unknown[] },
  ]);
  const statRows = (stats as unknown as { rows: { packId: string; revenue: number; units: number }[] }).rows ?? [];
  return {
    items: rows.map((r) => {
      const d = dtos.find((x) => x.id === r.id)!;
      const st = statRows.find((x) => x.packId === r.id);
      return {
        id: r.id,
        slug: r.slug,
        title: d.title.fr,
        status: r.status,
        isFeatured: r.isFeatured,
        price: r.price,
        originalPrice: d.originalPrice,
        savingsPct: d.savingsPct,
        itemCount: d.items.length,
        /** packs purchasable right now (limited by the tightest component) */
        available: d.maxQty,
        /** a component is missing / sold out / archived while the pack is active */
        broken: r.status === "active" && d.maxQty === 0,
        image: d.image,
        images: d.images,
        sold: Number(st?.units ?? 0),
        revenue: Number(st?.revenue ?? 0),
        createdAt: r.createdAt,
        updatedAt: r.updatedAt,
      };
    }),
    total,
    page,
    pageSize,
  };
}

export async function adminGetPack(packId: string) {
  const db = await getDb();
  const [row] = await db.select().from(packs).where(eq(packs.id, packId));
  if (!row) throw new AppError("NOT_FOUND", "Pack not found");
  const [dto] = await hydratePacks(db, [row]);
  const [trs, comps] = await Promise.all([
    db.select().from(packTranslations).where(eq(packTranslations.packId, packId)),
    db
      .select({
        variantId: productVariants.id,
        sku: productVariants.sku,
        price: productVariants.price,
        stock: productVariants.stock,
        isActive: productVariants.isActive,
        code: productVariants.code,
        qty: packItems.qty,
        productId: products.id,
        productName: products.name,
        productSlug: products.slug,
        productStatus: products.status,
      })
      .from(packItems)
      .innerJoin(productVariants, eq(productVariants.id, packItems.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(eq(packItems.packId, packId))
      .orderBy(asc(packItems.position), asc(packItems.id)),
  ]);
  const ids = comps.map((c) => c.variantId);
  const productIds = [...new Set(comps.map((c) => c.productId))];
  const [labels, imgs, [sold]] = await Promise.all([
    ids.length ? db.select().from(variantTranslations).where(inArray(variantTranslations.variantId, ids)) : [],
    productIds.length ? db.select().from(productImages).where(inArray(productImages.productId, productIds)).orderBy(asc(productImages.position)) : [],
    db.select({ units: soldUnitsSql }).from(packs).where(eq(packs.id, packId)),
  ]);
  const copy = (l: Locale) => {
    const t = trs.find((x) => x.locale === l);
    return t ? { title: t.title, description: t.description } : null;
  };
  return {
    ...dto,
    status: row.status,
    position: row.position,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    translations: { fr: copy("fr"), ar: copy("ar") },
    sold: Number(sold?.units ?? 0),
    adminItems: comps.map((c) => ({
      variantId: c.variantId,
      sku: c.sku,
      qty: c.qty,
      unitPrice: c.price,
      stock: c.stock,
      isActive: c.isActive,
      productId: c.productId,
      productName: c.productName,
      productSlug: c.productSlug,
      productStatus: c.productStatus,
      label: labels.find((x) => x.variantId === c.variantId && x.locale === "fr")?.label ?? c.code,
      image: imgs.find((i) => i.productId === c.productId)?.url ?? null,
    })),
  };
}

async function writeItems(tx: Tx, packId: string, items: PackInput["items"]) {
  const found = await tx
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(inArray(productVariants.id, items.map((i) => i.variantId)));
  if (found.length !== new Set(items.map((i) => i.variantId)).size) {
    throw new AppError("VALIDATION", "A component variant does not exist", { fields: { items: "unknown_variant" } });
  }
  await tx.delete(packItems).where(eq(packItems.packId, packId));
  await tx.insert(packItems).values(items.map((i, position) => ({ packId, variantId: i.variantId, qty: i.qty, position })));
}

async function writeTranslations(tx: DbOrTx, packId: string, tr: PackInput["translations"]) {
  for (const [locale, t] of Object.entries(tr) as [Locale, { title: string; description?: string }][]) {
    if (!t) continue;
    await tx
      .insert(packTranslations)
      .values({ packId, locale, title: t.title, description: t.description ?? "" })
      .onConflictDoUpdate({ target: [packTranslations.packId, packTranslations.locale], set: { title: t.title, description: t.description ?? "" } });
  }
}

export async function createPack(input: PackInput, actor: AuditActor) {
  const db = await getDb();
  const id = await db
    .transaction(async (tx) => {
      const [p] = await tx
        .insert(packs)
        .values({ slug: input.slug, status: input.status ?? "draft", isFeatured: input.isFeatured ?? false, position: input.position ?? 0, price: input.price })
        .returning();
      await writeTranslations(tx, p.id, input.translations);
      await writeItems(tx, p.id, input.items);
      await audit(tx, actor, "pack.create", { type: "pack", id: p.id }, { after: input });
      return p.id;
    })
    .catch(mapUnique);
  return adminGetPack(id);
}

export async function updatePack(packId: string, patch: Partial<PackInput> & { expectedUpdatedAt?: string }, actor: AuditActor) {
  const db = await getDb();
  const { expectedUpdatedAt, ...input } = patch;
  await db
    .transaction(async (tx) => {
      const [before] = await tx.select().from(packs).where(eq(packs.id, packId)).for("update");
      if (!before) throw new AppError("NOT_FOUND", "Pack not found");
      if (expectedUpdatedAt && new Date(expectedUpdatedAt).getTime() !== before.updatedAt.getTime()) {
        throw new AppError("CONFLICT", "This pack was changed by someone else. Reload to see the latest version.", { reason: "stale" });
      }
      const set: Partial<typeof packs.$inferInsert> = { updatedAt: new Date() };
      if (input.slug !== undefined) set.slug = input.slug;
      if (input.status !== undefined) set.status = input.status;
      if (input.isFeatured !== undefined) set.isFeatured = input.isFeatured;
      if (input.position !== undefined) set.position = input.position;
      if (input.price !== undefined) set.price = input.price;
      await tx.update(packs).set(set).where(eq(packs.id, packId));
      if (input.translations) await writeTranslations(tx, packId, input.translations);
      if (input.items) await writeItems(tx, packId, input.items);
      await audit(tx, actor, "pack.update", { type: "pack", id: packId }, { before, after: input });
    })
    .catch(mapUnique);
  return adminGetPack(packId);
}

/** Soft delete: archives the pack (orders keep their snapshots; carts holding it show it as unavailable). */
export async function archivePack(packId: string, actor: AuditActor) {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const [row] = await tx.update(packs).set({ status: "archived", updatedAt: new Date() }).where(eq(packs.id, packId)).returning({ id: packs.id });
    if (!row) throw new AppError("NOT_FOUND", "Pack not found");
    await audit(tx, actor, "pack.archive", { type: "pack", id: packId });
  });
}

export async function bulkUpdatePacks(ids: string[], patch: { status?: "draft" | "active" | "archived"; isFeatured?: boolean }, actor: AuditActor) {
  const db = await getDb();
  return db.transaction(async (tx) => {
    const set: Partial<typeof packs.$inferInsert> = { updatedAt: new Date() };
    if (patch.status) set.status = patch.status;
    if (patch.isFeatured !== undefined) set.isFeatured = patch.isFeatured;
    const before = await tx
      .select({ id: packs.id, status: packs.status, slug: packs.slug })
      .from(packs)
      .where(inArray(packs.id, ids))
      .orderBy(asc(packs.id))
      .for("update");
    if (before.length === 0) throw new AppError("NOT_FOUND", "No matching packs");
    await tx.update(packs).set(set).where(inArray(packs.id, before.map((b) => b.id)));
    for (const b of before) await audit(tx, actor, "pack.bulk_update", { type: "pack", id: b.id }, { before: { status: b.status }, after: patch });
    return { updated: before.length, slugs: before.map((b) => b.slug) };
  });
}
