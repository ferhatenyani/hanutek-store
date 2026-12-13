import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { ADMIN, checkoutBody, Client, freshDb } from "./helpers";
import * as packsRoute from "@/app/api/v1/packs/route";
import * as packRoute from "@/app/api/v1/packs/[slug]/route";
import * as cartPacks from "@/app/api/v1/cart/packs/route";
import * as cartPack from "@/app/api/v1/cart/packs/[packId]/route";
import * as cartItems from "@/app/api/v1/cart/items/route";
import * as cartRoute from "@/app/api/v1/cart/route";
import * as orders from "@/app/api/v1/orders/route";
import * as login from "@/app/api/v1/auth/login/route";
import * as adminPacks from "@/app/api/v1/admin/packs/route";
import * as adminPack from "@/app/api/v1/admin/packs/[id]/route";
import * as adminBulk from "@/app/api/v1/admin/packs/bulk/route";
import * as adminOrder from "@/app/api/v1/admin/orders/[number]/route";
import * as adminStatus from "@/app/api/v1/admin/orders/[number]/status/route";
import { orderItems, productVariants } from "@/server/db/schema";
import { allocatePackPrice } from "@/server/services/packs";
import type { Db } from "@/server/db/client";
import type { PackDTO } from "@/lib/api-types";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());

const stockOf = async (id: string) => (await db.select({ s: productVariants.stock }).from(productVariants).where(eq(productVariants.id, id)))[0].s;
const getPack = async (slug: string): Promise<PackDTO> => (await new Client().call(packRoute.GET, "GET", `/api/v1/packs/${slug}`, { params: { slug } })).data.pack;

describe("allocatePackPrice", () => {
  it("always sums to the pack price", () => {
    for (const [price, list] of [[5000, [3000, 3200]], [1000, [1, 1, 1]], [99, [7, 13, 21]], [0, [10, 20]], [900, [0, 0, 0]]] as [number, number[]][]) {
      const out = allocatePackPrice(price, list);
      expect(out.reduce((a, b) => a + b, 0)).toBe(price);
      expect(out.every((x) => x >= 0)).toBe(true);
    }
  });
});

describe("storefront packs", () => {
  it("lists active seeded packs with savings", async () => {
    const r = await new Client().call(packsRoute.GET, "GET", "/api/v1/packs");
    expect(r.status).toBe(200);
    expect(r.data.total).toBe(3);
    const p = r.data.items[0] as PackDTO;
    expect(p.items.length).toBeGreaterThan(1);
    expect(p.originalPrice).toBeGreaterThan(p.price);
    expect(p.savingsPct).toBeGreaterThan(0);
    expect(p.title.ar).toMatch(/[؀-ۿ]/);
  });

  it("filters packs by component product", async () => {
    const r = await new Client().call(packsRoute.GET, "GET", "/api/v1/packs", { query: { q: "dash" } });
    expect(r.data.items.map((p: PackDTO) => p.slug)).toContain("pack-securite-route");
  });

  it("404s on unknown or draft packs", async () => {
    expect((await new Client().call(packRoute.GET, "GET", "/api/v1/packs/nope", { params: { slug: "nope" } })).status).toBe(404);
  });
});

describe("packs in cart and checkout (expanded into component lines)", () => {
  it("prices one cart line at the pack price, expands at checkout, decrements stock per variant", async () => {
    const pack = await getPack("pack-securite-route");
    const before = await Promise.all(pack.items.map((i) => stockOf(i.variantId)));
    const c = new Client();
    const add = await c.call(cartPacks.POST, "POST", "/api/v1/cart/packs", { body: { packId: pack.id, qty: 2 } });
    expect(add.status).toBe(200);
    expect(add.data.cart.packs).toHaveLength(1);
    expect(add.data.cart.lines).toHaveLength(0);
    expect(add.data.cart.count).toBe(2);
    expect(add.data.cart.subtotal).toBe(pack.price * 2);

    const placed = await c.call(orders.POST, "POST", "/api/v1/orders", { body: checkoutBody() });
    expect(placed.status).toBe(201);
    const order = placed.data.order;
    expect(order.total).toBe(pack.price * 2);
    expect(order.items).toHaveLength(pack.items.length);
    expect(order.items.reduce((s: number, i: { lineTotal: number }) => s + i.lineTotal, 0)).toBe(pack.price * 2);
    expect(order.items.every((i: { pack: { slug: string; qty: number } | null }) => i.pack?.slug === "pack-securite-route" && i.pack.qty === 2)).toBe(true);
    const after = await Promise.all(pack.items.map((i) => stockOf(i.variantId)));
    pack.items.forEach((it, i) => expect(after[i]).toBe(before[i] - it.qty * 2));

    // cart emptied
    expect((await c.call(cartRoute.GET, "GET", "/api/v1/cart")).data.cart.packs).toHaveLength(0);
  });

  it("combines a pack with a standalone line of a component and restocks everything on cancel", async () => {
    const pack = await getPack("pack-entretien-complet");
    const first = pack.items[0];
    const before = await stockOf(first.variantId);
    const c = new Client();
    await c.call(cartPacks.POST, "POST", "/api/v1/cart/packs", { body: { packId: pack.id, qty: 1 } });
    await c.call(cartItems.POST, "POST", "/api/v1/cart/items", { body: { variantId: first.variantId, qty: 2 } });
    const placed = await c.call(orders.POST, "POST", "/api/v1/orders", { body: checkoutBody() });
    expect(placed.status).toBe(201);
    const order = placed.data.order;
    expect(order.total).toBe(pack.price + first.unitPrice * 2);
    expect(await stockOf(first.variantId)).toBe(before - first.qty - 2);

    const a = new Client();
    await a.call(login.POST, "POST", "/api/v1/auth/login", { body: ADMIN });
    const detail = await a.call(adminOrder.GET, "GET", `/api/v1/admin/orders/${order.number}`, { params: { number: order.number } });
    expect(detail.data.order.items.some((i: { pack: unknown }) => i.pack)).toBe(true);
    for (const status of ["confirmed", "cancelled"]) {
      const r = await a.call(adminStatus.POST, "POST", `/api/v1/admin/orders/${order.number}/status`, { params: { number: order.number }, body: { status } });
      expect(r.status).toBe(200);
    }
    expect(await stockOf(first.variantId)).toBe(before);
    const rows = await db.select().from(orderItems);
    expect(rows.filter((r) => r.packSlug === "pack-entretien-complet").length).toBe(pack.items.length);
  });

  it("blocks checkout when a component lacks stock for the requested pack quantity", async () => {
    const pack = await getPack("pack-confort-cabine");
    const c = new Client();
    await c.call(cartPacks.POST, "POST", "/api/v1/cart/packs", { body: { packId: pack.id, qty: 3 } });
    await db.update(productVariants).set({ stock: 2 }).where(eq(productVariants.id, pack.items[0].variantId));
    const placed = await c.call(orders.POST, "POST", "/api/v1/orders", { body: checkoutBody() });
    expect(placed.status).toBe(409);
    const cart = (await c.call(cartRoute.GET, "GET", "/api/v1/cart")).data.cart;
    expect(cart.packs[0].available).toBe(false);
    expect(cart.packs[0].maxQty).toBe(2);
    // adding more is capped by the tightest component
    const capped = await c.call(cartPack.PATCH, "PATCH", `/api/v1/cart/packs/${pack.id}`, { params: { packId: pack.id }, body: { qty: 9 } });
    expect(capped.data.cart.packs[0].qty).toBe(2);
    const removed = await c.call(cartPack.DELETE, "DELETE", `/api/v1/cart/packs/${pack.id}`, { params: { packId: pack.id } });
    expect(removed.data.cart.packs).toHaveLength(0);
  });
});

describe("admin packs", () => {
  it("creates, updates, bulk-archives packs; rejects bad input; requires permission", async () => {
    const a = new Client();
    await a.call(login.POST, "POST", "/api/v1/auth/login", { body: ADMIN });
    const base = await getPack("pack-securite-route");
    const body = {
      slug: "mon-pack-test",
      price: 9000,
      status: "active",
      translations: { fr: { title: "Mon pack", description: "Desc" } },
      items: [{ variantId: base.items[0].variantId, qty: 2 }, { variantId: base.items[1].variantId, qty: 1 }],
    };
    expect((await new Client().call(adminPacks.POST, "POST", "/api/v1/admin/packs", { body })).status).toBe(401);
    const created = await a.call(adminPacks.POST, "POST", "/api/v1/admin/packs", { body });
    expect(created.status).toBe(201);
    const id = created.data.pack.id as string;
    expect(created.data.pack.adminItems).toHaveLength(2);
    expect((await a.call(adminPacks.POST, "POST", "/api/v1/admin/packs", { body })).status).toBe(409); // slug taken
    expect((await a.call(adminPacks.POST, "POST", "/api/v1/admin/packs", { body: { ...body, slug: "x-y", items: [] } })).status).toBe(422);
    expect((await a.call(adminPacks.POST, "POST", "/api/v1/admin/packs", { body: { ...body, slug: "x-z", items: [{ variantId: base.items[0].variantId, qty: 1 }, { variantId: base.items[0].variantId, qty: 1 }] } })).status).toBe(422);

    const upd = await a.call(adminPack.PATCH, "PATCH", `/api/v1/admin/packs/${id}`, { params: { id }, body: { price: 8000, items: [{ variantId: base.items[0].variantId, qty: 3 }] } });
    expect(upd.status).toBe(200);
    expect(upd.data.pack.price).toBe(8000);
    expect(upd.data.pack.items).toHaveLength(1);
    const stale = await a.call(adminPack.PATCH, "PATCH", `/api/v1/admin/packs/${id}`, { params: { id }, body: { price: 7000, expectedUpdatedAt: created.data.pack.updatedAt } });
    expect(stale.status).toBe(409);

    const list = await a.call(adminPacks.GET, "GET", "/api/v1/admin/packs", { query: { search: "mon" } });
    expect(list.data.items.map((p: { slug: string }) => p.slug)).toEqual(["mon-pack-test"]);
    const bulk = await a.call(adminBulk.POST, "POST", "/api/v1/admin/packs/bulk", { body: { ids: [id], patch: { status: "archived" } } });
    expect(bulk.data.updated).toBe(1);
    expect((await new Client().call(packRoute.GET, "GET", "/api/v1/packs/mon-pack-test", { params: { slug: "mon-pack-test" } })).status).toBe(404);
    expect((await a.call(adminPack.DELETE, "DELETE", `/api/v1/admin/packs/${id}`, { params: { id } })).status).toBe(200);
  });
});
