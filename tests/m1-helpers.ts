import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { expect } from "vitest";
import { ADMIN, checkoutBody, Client } from "./helpers";
import * as login from "@/app/api/v1/auth/login/route";
import * as register from "@/app/api/v1/auth/register/route";
import * as product from "@/app/api/v1/products/[slug]/route";
import * as cartItems from "@/app/api/v1/cart/items/route";
import * as ordersRoute from "@/app/api/v1/orders/route";
import * as adminStatus from "@/app/api/v1/admin/orders/[number]/status/route";
import { users } from "@/server/db/schema";
import type { Db } from "@/server/db/client";
import type { OrderStatus, ProductDTO } from "@/lib/api-types";

export async function adminClient() {
  const c = new Client();
  const r = await c.call(login.POST, "POST", "/api/v1/auth/login", { body: ADMIN });
  expect(r.status).toBe(200);
  return c;
}

/** A signed-in staff member (role changed in the DB, then logged in again). */
export async function staffClient(db: Db, email = `staff-${Math.random().toString(36).slice(2)}@test.dz`) {
  const c = new Client();
  const password = "Staff-pass-123";
  const r = await c.call(register.POST, "POST", "/api/v1/auth/register", { body: { name: "Staff Member", email, password, acceptTerms: true } });
  expect(r.status).toBe(201);
  await db.update(users).set({ role: "staff" }).where(eq(users.email, email));
  const s = new Client();
  expect((await s.call(login.POST, "POST", "/api/v1/auth/login", { body: { email, password } })).status).toBe(200);
  return s;
}

export async function getProduct(slug: string): Promise<ProductDTO> {
  return (await new Client().call(product.GET, "GET", `/api/v1/products/${slug}`, { params: { slug } })).data.product;
}

/** Guest checkout of one product; returns the order DTO. */
export async function placeOrder(slug: string, qty = 1) {
  const g = new Client();
  const p = await getProduct(slug);
  await g.call(cartItems.POST, "POST", "/api/v1/cart/items", { body: { variantId: p.variants[0].id, qty } });
  const r = await g.call(ordersRoute.POST, "POST", "/api/v1/orders", { body: checkoutBody() });
  expect(r.status).toBe(201);
  return { order: r.data.order as { number: string; subtotal: number; discount: number; shippingFee: number; total: number }, product: p };
}

export async function setStatus(admin: Client, number: string, status: OrderStatus, extra: Record<string, unknown> = {}) {
  return admin.call(adminStatus.POST, "POST", `/api/v1/admin/orders/${number}/status`, { params: { number }, body: { status, ...extra } });
}

/** Walks an order through statuses, asserting each step succeeds. */
export async function advance(admin: Client, number: string, statuses: OrderStatus[], tracking?: string) {
  for (const s of statuses) {
    const r = await setStatus(admin, number, s, s === "shipped" ? { carrier: "ZR Express", trackingNumber: tracking ?? `ZR-${number}` } : {});
    expect(r.status, `${s}: ${JSON.stringify(r.data)}`).toBe(200);
  }
}

export const DELIVERED_PATH: OrderStatus[] = ["confirmed", "packed", "shipped", "delivered"];

/**
 * TEST FIXTURE ONLY: the official workflow retrieved from the EL reference ZR
 * account (docs/reference/zr-express). It is never seeded as hanutek data.
 */
export function zrWorkflowFixture() {
  const raw = JSON.parse(readFileSync(path.join(process.cwd(), "docs/reference/zr-express/workflows-search.raw.2026-11-29.json"), "utf8"));
  return raw as { items: { id: string; name: string; isDefault: boolean; states: { id: string; name: string; description: string; situations: { slug: string }[] }[] }[] };
}

/** A fetch mock routing by "METHOD path" (path after the base URL). Records requests. */
export function mockFetch(routes: Record<string, (body: unknown, url: URL) => { status?: number; json?: unknown; headers?: Record<string, string> }>) {
  const calls: { method: string; url: string; headers: Record<string, string>; body: unknown }[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, url, headers: Object.fromEntries(Object.entries((init?.headers as Record<string, string>) ?? {})), body });
    const p = new URL(url).pathname.replace(/^\/api\/v1/, "");
    const handler = routes[`${method} ${p}`];
    if (!handler) return new Response("not found", { status: 404 });
    const out = handler(body, new URL(url));
    return new Response(out.json === undefined ? "" : JSON.stringify(out.json), { status: out.status ?? 200, headers: { "content-type": "application/json", ...(out.headers ?? {}) } });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

export const TEST_TENANT = "11111111-2222-4333-8444-555555555555";
export const TEST_API_KEY = "test-zr-api-key-0123456789abcdef";
