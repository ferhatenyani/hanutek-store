import { test, expect, gotoStore, toastText, pageApi, fillCheckout } from "../support";

type CartJson = { cart: { count: number; subtotal: number; total: number; lines: unknown[]; packs: { qty: number; lineTotal: number; unitPrice: number }[] } };
type OrderJson = { order: { total: number; items: { name: string; qty: number; lineTotal: number; pack: { qty: number } | null }[] } };

test.describe("packs", () => {
  test("home carousel and the Packs tab list the same pack; Products tab does not", async ({ page, admin }) => {
    const a = await admin.product({ variants: [{ price: 4000, stock: 30 }] });
    const b = await admin.product({ variants: [{ price: 3000, stock: 30 }] });
    const pack = await admin.pack({ price: 6000, items: [{ variantId: a.variants[0].id }, { variantId: b.variants[0].id }], status: "active" });
    await admin.call("PATCH", `/packs/${(await admin.call<{ items: { id: string; slug: string }[] }>("GET", `/packs?search=${pack.slug}`)).items[0].id}`, { isFeatured: true });

    // home: the featured pack sits first in the carousel
    await gotoStore(page, "/");
    const carousel = page.getByTestId("pack-carousel");
    await expect(carousel.getByRole("link", { name: pack.title })).toBeVisible();

    // catalogue: tabs
    await gotoStore(page, "/products");
    await expect(page.getByTestId("tab-products")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("pack-card")).toHaveCount(0);
    await page.getByTestId("tab-packs").click();
    await expect(page).toHaveURL(/view=packs/);
    await expect(page.getByTestId("tab-packs")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("pack-card").filter({ hasText: pack.title })).toBeVisible();
    await expect(page.locator(".product-grid")).toHaveCount(0);
    await expect(page.getByText("−14%")).toBeVisible(); // 7000 → 6000
    // search is shared
    await page.goto(`/products?view=packs&q=${encodeURIComponent(pack.title)}`);
    await expect(page.getByTestId("pack-card")).toHaveCount(1);
    await page.getByTestId("tab-products").click();
    await expect(page).not.toHaveURL(/view=packs/);
  });

  test("product page offers the packs containing it", async ({ page, admin }) => {
    const a = await admin.product({ variants: [{ price: 2000, stock: 30 }] });
    const b = await admin.product({ variants: [{ price: 2500, stock: 30 }] });
    const pack = await admin.pack({ price: 4000, items: [{ variantId: a.variants[0].id }, { variantId: b.variants[0].id }] });
    await gotoStore(page, `/products/${a.slug}`);
    await expect(page.getByTestId("product-packs").getByRole("link", { name: pack.title })).toBeVisible();
    const lonely = await admin.product();
    await gotoStore(page, `/products/${lonely.slug}`);
    await expect(page.getByTestId("product-packs")).toHaveCount(0);
  });

  test("pack page → cart → checkout: one cart line, order expanded into component lines, stock decremented", async ({ page, admin }) => {
    const a = await admin.product({ variants: [{ price: 4000, stock: 10 }] });
    const b = await admin.product({ variants: [{ price: 3000, stock: 10 }] });
    const pack = await admin.pack({ price: 6001, items: [{ variantId: a.variants[0].id, qty: 1 }, { variantId: b.variants[0].id, qty: 2 }] });

    await gotoStore(page, `/packs/${pack.slug}`);
    await expect(page.getByRole("heading", { level: 1, name: pack.title })).toBeVisible();
    await expect(page.getByText(/Économisez/).first()).toBeVisible();
    await page.getByRole("button", { name: "Augmenter la quantité" }).click();
    await page.getByRole("button", { name: "Ajouter au panier", exact: true }).click();
    await expect(toastText(page, "Ajouté au panier")).toBeVisible();

    await gotoStore(page, "/cart");
    const row = page.getByTestId("cart-pack-row");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(pack.title);
    await expect(row).toContainText(a.name);
    const cart = (await pageApi<CartJson>(page, "GET", "/cart")).json.cart;
    expect(cart.packs[0]).toMatchObject({ qty: 2, unitPrice: 6001, lineTotal: 12002 });
    expect(cart.total).toBe(12002);

    await page.getByRole("button", { name: "Passer commande" }).click();
    await fillCheckout(page.locator("#checkout"));
    await page.getByRole("button", { name: /Confirmer la commande/ }).click();
    await expect(page).toHaveURL(/\/order\/HT-\d+\?confirmed=1/, { timeout: 15_000 });
    await expect(page.getByTestId("order-pack-header")).toContainText(pack.title);
    const number = page.url().match(/HT-\d+/)![0];

    // the stored order has plain component lines that add up to exactly what was paid
    const order = (await admin.call<OrderJson>("GET", `/orders/${number}`)).order;
    expect(order.total).toBe(12002);
    expect(order.items).toHaveLength(2);
    expect(order.items.reduce((s, i) => s + i.lineTotal, 0)).toBe(12002);
    expect(order.items.map((i) => i.qty).sort()).toEqual([2, 4]);
    expect(order.items.every((i) => i.pack?.qty === 2)).toBe(true);
    const after = (await admin.call<{ product: { adminVariants: { stock: number }[] } }>("GET", `/products/${a.id}`)).product.adminVariants[0].stock;
    expect(after).toBe(8);
  });

  test("a pack with a sold-out component is shown as unavailable and cannot be added", async ({ page, admin }) => {
    const a = await admin.product({ variants: [{ price: 2000, stock: 5 }] });
    const b = await admin.product({ variants: [{ price: 2000, stock: 0 }] });
    const pack = await admin.pack({ price: 3500, items: [{ variantId: a.variants[0].id }, { variantId: b.variants[0].id }] });
    await gotoStore(page, `/packs/${pack.slug}`);
    await expect(page.getByRole("button", { name: "Pack indisponible" }).first()).toBeDisabled();
  });
});
