import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { checkoutBody, Client, freshDb } from "./helpers";
import { adminClient, advance, DELIVERED_PATH, getProduct, mockFetch } from "./m1-helpers";
import * as metaSettings from "@/app/api/v1/admin/integrations/meta/route";
import * as diagnostics from "@/app/api/v1/admin/marketing/capi/diagnostics/route";
import * as session from "@/app/api/v1/auth/session/route";
import * as cartItems from "@/app/api/v1/cart/items/route";
import * as ordersRoute from "@/app/api/v1/orders/route";
import * as track from "@/app/api/v1/track/route";
import { capiEvents, orderAttributions } from "@/server/db/schema-meta";
import { orders } from "@/server/db/schema";
import { buildUserData, normCity, normEmail, normName, normPhone, splitName } from "@/server/meta/hashing";
import { dispatchCapi, MAX_ATTEMPTS } from "@/server/meta/capi/dispatch";
import { parseAttribution } from "@/server/meta/tracking-context";
import { purchaseEventId } from "@/lib/tracking-shared";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const PIXEL = "123456789012345";
const TOKEN = "EAAB-test-capi-token-0123456789";
const FBP = "fb.1.1700000000000.1234567890";

async function configure(over: Record<string, unknown> = {}) {
  const admin = await adminClient();
  const r = await admin.call(metaSettings.PUT, "PUT", "/x", { body: { pixelId: PIXEL, pixelEnabled: true, capiEnabled: true, capiToken: TOKEN, lifecycleEvents: false, testEventCode: "", ...over } });
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return admin;
}

function shopper(consent: "granted" | "denied" | null, attr?: object) {
  const c = new Client();
  if (consent) c.jar.set("hk_consent", { value: consent, path: "/" });
  if (attr) c.jar.set("hk_attr", { value: JSON.stringify(attr), path: "/" });
  c.jar.set("_fbp", { value: FBP, path: "/" });
  return c;
}

async function checkout(c: Client, slug = "jumpcore-1000-starter", body = checkoutBody()) {
  const p = await getProduct(slug);
  await c.call(cartItems.POST, "POST", "/api/v1/cart/items", { body: { variantId: p.variants[0].id, qty: 1 } });
  const r = await c.call(ordersRoute.POST, "POST", "/api/v1/orders", { body, headers: { referer: "http://localhost:3000/cart" } });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data as { order: { number: string; subtotal: number; discount: number }; metaEventId: string };
}

const eventsOf = (name: string) => db.select().from(capiEvents).where(eq(capiEvents.eventName, name));

describe("customer information hashing (Meta normalisation)", () => {
  it("normalises then SHA-256; omits empty values; never hashes technical ids", () => {
    expect(normEmail("  Yacine@Example.DZ ")).toBe("yacine@example.dz");
    expect(normPhone("0550 12 34 56")).toBe("213550123456");
    expect(normPhone("+213 550-12-34-56")).toBe("213550123456");
    expect(normPhone("00213550123456")).toBe("213550123456");
    expect(normName("Benali-Ould")).toBe("benaliould");
    expect(normCity("Alger Centre")).toBe("algercentre");
    expect(splitName("Yacine Ben Ali")).toEqual({ fn: "yacine", ln: "benali" });
    const ud = buildUserData({ email: "Yacine@Example.dz", phone: "0550123456", fullName: "Yacine Benali", city: "Alger Centre", zip: "16000" }, { ip: "41.200.1.2", userAgent: "UA", fbp: FBP });
    expect(ud.em).toEqual([sha("yacine@example.dz")]);
    expect(ud.ph).toEqual([sha("213550123456")]);
    expect(ud.country).toEqual([sha("dz")]);
    expect(ud.client_ip_address).toBe("41.200.1.2");
    expect(ud.fbp).toBe(FBP);
    expect(buildUserData({ email: "" }, { ip: "local" })).toEqual({});
    expect(Object.keys(buildUserData({ email: "a@b.dz", phone: "0550123456" }, {}, ["ph"]))).toEqual(["ph"]); // data minimisation
  });

  it("rejects malformed attribution cookies", () => {
    expect(parseAttribution("not json")).toBeNull();
    expect(parseAttribution(JSON.stringify({ v: 1, first: { at: 1, s: "<script>" }, last: { at: 1 } }))).toBeNull();
    expect(parseAttribution(JSON.stringify({ v: 1, first: { at: 1, s: "facebook" }, last: { at: 2, c: "120200000000001" } }))).not.toBeNull();
  });
});

describe("Meta settings (admin)", () => {
  it("CAPI needs a pixel id and a token; the token is write-only; session exposes only public flags", async () => {
    const admin = await adminClient();
    const noToken = await admin.call(metaSettings.PUT, "PUT", "/x", { body: { pixelId: PIXEL, capiEnabled: true } });
    expect(noToken.status).toBe(422);
    expect(noToken.data.error.fields.capiToken).toBe("required");
    expect((await new Client().call(session.POST, "POST", "/api/v1/auth/session")).data.features).toMatchObject({ metaPixelId: null, metaCapi: false });
    await configure();
    const view = await admin.call(metaSettings.GET, "GET", "/x");
    expect(JSON.stringify(view.data)).not.toContain(TOKEN);
    expect(view.data.credentials.find((c: { kind: string }) => c.kind === "capi_token")).toMatchObject({ configured: true });
    expect(view.data.urlParameters).toContain("{{ad.id}}");
    expect((await new Client().call(session.POST, "POST", "/api/v1/auth/session")).data.features).toMatchObject({ metaPixelId: PIXEL, metaCapi: true });
  });
});

describe("Purchase = submitted COD order (Conversions API outbox)", () => {
  beforeEach(async () => {
    await configure();
  });

  it("one Purchase per order, even on an idempotent replay; hashed data only; value = product amount", async () => {
    const attr = { v: 1, first: { at: 1_700_000_000_000, s: "facebook", lp: "/products" }, last: { at: 1_700_000_100_000, s: "facebook", m: "paid", c: "120200000000001", t: "120200000000002", co: "120200000000003", fbclid: "IwAR0abcdefghij" } };
    const c = shopper("granted", attr);
    const body = checkoutBody();
    const first = await checkout(c, "jumpcore-1000-starter", body);
    expect(first.metaEventId).toBe(purchaseEventId(first.order.number));
    // replay of the same submit: same order, same event id, no new row
    const replay = await c.call(ordersRoute.POST, "POST", "/api/v1/orders", { body });
    expect(replay.data.order.number).toBe(first.order.number);
    const rows = (await eventsOf("Purchase")).filter((e) => e.eventId === first.metaEventId);
    expect(rows).toHaveLength(1);
    const ev = rows[0].payload as { user_data: Record<string, unknown>; custom_data: Record<string, unknown>; event_source_url: string; action_source: string };
    expect(rows[0].status).toBe("pending");
    expect(ev.action_source).toBe("website");
    expect(ev.event_source_url).toBe("http://localhost:3000/cart");
    expect(ev.custom_data).toMatchObject({ currency: "DZD", value: first.order.subtotal - first.order.discount, order_id: first.order.number });
    expect(ev.user_data.em).toEqual([sha("yacine@example.dz")]);
    expect(ev.user_data.fbp).toBe(FBP);
    expect(ev.user_data.fbc).toBe("fb.1.1700000100000.IwAR0abcdefghij");
    expect(JSON.stringify(ev)).not.toMatch(/yacine@example|Benali|0550/);
    // backend attribution resolved from the recommended URL parameters
    const [o] = await db.select().from(orders).where(eq(orders.number, first.order.number));
    const [a] = await db.select().from(orderAttributions).where(eq(orderAttributions.orderId, o.id));
    expect(a).toMatchObject({ consentMarketing: true, metaCampaignId: "120200000000001", metaAdsetId: "120200000000002", metaAdId: "120200000000003", fbclid: "IwAR0abcdefghij" });
  });

  it("the database refuses a second Purchase for the same order", async () => {
    const { order } = await checkout(shopper("granted"), "gripdash-phone-mount");
    const [o] = await db.select().from(orders).where(eq(orders.number, order.number));
    await expect(db.insert(capiEvents).values({ eventId: "purchase:dup-attempt", eventName: "Purchase", orderId: o.id, eventTime: new Date(), payload: {} })).rejects.toThrow();
  });

  it("without consent: nothing is sent, identifiers are dropped, campaign parameters kept", async () => {
    const attr = { v: 1, first: { at: 1, s: "facebook" }, last: { at: 2, s: "facebook", co: "120200000000009", fbclid: "IwAR0zzzzzzzzzz" } };
    const { order, metaEventId } = await checkout(shopper("denied", attr), "lumencore-led-pair");
    const [row] = (await eventsOf("Purchase")).filter((e) => e.eventId === metaEventId);
    expect(row).toMatchObject({ status: "skipped_no_consent", payload: {} });
    const [o] = await db.select().from(orders).where(eq(orders.number, order.number));
    const [a] = await db.select().from(orderAttributions).where(eq(orderAttributions.orderId, o.id));
    expect(a).toMatchObject({ consentMarketing: false, fbclid: null, fbp: null, fbc: null, metaAdId: "120200000000009" });
  });

  it("Conversions API off: no outbox rows, the checkout is unaffected", async () => {
    await configure({ capiEnabled: false });
    const { metaEventId } = await checkout(shopper("granted"), "snowfoam-cannon-lance");
    expect((await eventsOf("Purchase")).filter((e) => e.eventId === metaEventId)).toHaveLength(0);
  });
});

describe("browser events forwarded server-side", () => {
  beforeEach(async () => {
    await configure();
  });

  it("AddToCart carries the browser event id; value comes from the server cart", async () => {
    const c = shopper("granted");
    const p = await getProduct("jumpcore-1000-starter");
    await c.call(cartItems.POST, "POST", "/x", { body: { variantId: p.variants[0].id, qty: 2 }, headers: { "x-event-id": "atc-0001-abcdef" } });
    const [row] = (await eventsOf("AddToCart")).filter((e) => e.eventId === "atc-0001-abcdef");
    expect((row.payload as { custom_data: { value: number } }).custom_data.value).toBe(p.variants[0].price * 2);
    await shopper("denied").call(cartItems.POST, "POST", "/x", { body: { variantId: p.variants[0].id, qty: 1 }, headers: { "x-event-id": "atc-0002-abcdef" } });
    expect((await eventsOf("AddToCart")).some((e) => e.eventId === "atc-0002-abcdef")).toBe(false);
  });

  it("the beacon: consent-gated, values from the database, strict input", async () => {
    const c = shopper("granted");
    const p = await getProduct("gripdash-phone-mount");
    const send = (cl: Client, body: object) => cl.call(track.POST, "POST", "/api/v1/track", { body });
    expect((await send(c, { eventName: "ViewContent", eventId: "vc-0001-abcdef", productSlug: p.slug, url: "http://localhost:3000/products/x", value: 1 })).status).toBe(204);
    const [vc] = (await eventsOf("ViewContent")).filter((e) => e.eventId === "vc-0001-abcdef");
    expect((vc.payload as { custom_data: { value: number }; event_source_url: string }).custom_data.value).toBe(p.variants[0].price);
    expect((vc.payload as { event_source_url: string }).event_source_url).toBe("http://localhost:3000/products/x");
    // foreign page URL ignored
    await send(c, { eventName: "PageView", eventId: "pv-0001-abcdef", url: "https://evil.example/x" });
    const [pv] = (await eventsOf("PageView")).filter((e) => e.eventId === "pv-0001-abcdef");
    expect((pv.payload as { event_source_url?: string }).event_source_url).toBeUndefined();
    expect((await send(c, { eventName: "Purchase", eventId: "x-0001-abcdef" })).status).toBe(422);
    expect((await send(c, { eventName: "PageView", eventId: "bad id!" })).status).toBe(422);
    expect((await send(shopper(null), { eventName: "PageView", eventId: "pv-0002-abcdef" })).status).toBe(204);
    expect((await eventsOf("PageView")).some((e) => e.eventId === "pv-0002-abcdef")).toBe(false);
  });
});

describe("dispatcher (mocked Graph API — live delivery NOT validated)", () => {
  beforeEach(async () => {
    await configure({ testEventCode: "TEST123" });
    await db.update(capiEvents).set({ status: "sent" }).where(sql`status in ('pending','failed','sending')`);
  });

  const seed = async (n: number, prefix: string, ageSec = 0) => {
    for (let i = 0; i < n; i++) {
      await db.insert(capiEvents).values({
        eventId: `${prefix}-${i}-abcdef`,
        eventName: "PageView",
        eventTime: new Date(Date.now() - ageSec * 1000),
        payload: { event_name: "PageView", event_id: `${prefix}-${i}-abcdef`, event_time: Math.floor(Date.now() / 1000) - ageSec, action_source: "website", user_data: {} },
        testEventCode: "TEST123",
      });
    }
  };
  const statusOf = async (prefix: string) => (await db.select().from(capiEvents)).filter((e) => e.eventId.startsWith(prefix)).map((e) => e.status);

  it("sends a batch with the token in the header and the test code; marks events sent", async () => {
    await seed(3, "ok");
    const m = mockFetch({ [`POST /v24.0/${PIXEL}/events`]: () => ({ json: { events_received: 3, fbtrace_id: "T1" } }) });
    const r = await dispatchCapi({ fetch: m.fetch });
    expect(r).toMatchObject({ sent: 3 });
    expect(m.calls[0].url).toContain(`/v24.0/${PIXEL}/events`);
    expect(m.calls[0].url).not.toContain(TOKEN);
    expect(m.calls[0].headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect((m.calls[0].body as { test_event_code: string; data: unknown[] }).test_event_code).toBe("TEST123");
    expect(await statusOf("ok")).toEqual(["sent", "sent", "sent"]);
  });

  it("transient errors back off and retry; repeated failure dead-letters", async () => {
    await seed(1, "retry");
    const m = mockFetch({ [`POST /v24.0/${PIXEL}/events`]: () => ({ status: 500, json: { error: { message: "Service temporarily unavailable", code: 2 } } }) });
    await dispatchCapi({ fetch: m.fetch });
    const [row] = (await db.select().from(capiEvents)).filter((e) => e.eventId.startsWith("retry"));
    expect(row).toMatchObject({ status: "failed", attempts: 1 });
    expect(row.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());
    expect(row.lastError).toContain("code 2");
    await db.update(capiEvents).set({ attempts: MAX_ATTEMPTS - 1, nextAttemptAt: new Date(Date.now() - 1000) }).where(eq(capiEvents.id, row.id));
    await dispatchCapi({ fetch: m.fetch });
    expect(await statusOf("retry")).toEqual(["dead"]);
  });

  it("a rejected batch is retried event by event: only the bad event is dead-lettered", async () => {
    await seed(3, "iso");
    const m = mockFetch({
      [`POST /v24.0/${PIXEL}/events`]: (body) => {
        const data = (body as { data: { event_id: string }[] }).data;
        const bad = data.some((e) => e.event_id === "iso-1-abcdef");
        return bad ? { status: 400, json: { error: { message: "Invalid parameter", code: 100, fbtrace_id: "X" } } } : { json: { events_received: data.length } };
      },
    });
    const r = await dispatchCapi({ fetch: m.fetch });
    expect(r).toMatchObject({ sent: 2, dead: 1 });
    expect(await statusOf("iso")).toEqual(["sent", "dead", "sent"]);
  });

  it("events older than 7 days are dead-lettered without being sent", async () => {
    await seed(1, "old", 8 * 86400);
    const m = mockFetch({});
    await dispatchCapi({ fetch: m.fetch });
    expect(m.calls).toHaveLength(0);
    expect(await statusOf("old")).toEqual(["dead"]);
  });
});

describe("COD lifecycle after the Purchase", () => {
  it("status changes never create a Purchase; optional custom events are off by default and unique", async () => {
    const admin = await configure();
    const { order } = await checkout(shopper("granted"), "jumpcore-1000-starter");
    await advance(admin, order.number, DELIVERED_PATH);
    const [o] = await db.select().from(orders).where(eq(orders.number, order.number));
    const mine = async () => db.select().from(capiEvents).where(eq(capiEvents.orderId, o.id));
    expect((await mine()).map((e) => e.eventName)).toEqual(["Purchase"]);

    await configure({ lifecycleEvents: true });
    const second = await checkout(shopper("granted"), "gripdash-phone-mount");
    await advance(admin, second.order.number, DELIVERED_PATH);
    const [o2] = await db.select().from(orders).where(eq(orders.number, second.order.number));
    const evs = await db.select().from(capiEvents).where(eq(capiEvents.orderId, o2.id));
    expect(evs.map((e) => e.eventName).sort()).toEqual(["OrderDelivered", "Purchase"]);
    expect((evs.find((e) => e.eventName === "OrderDelivered")!.payload as { action_source: string }).action_source).toBe("system_generated");
  });

  it("diagnostics never show a duplicate Purchase", async () => {
    const admin = await adminClient();
    const r = await admin.call(diagnostics.GET, "GET", "/api/v1/admin/marketing/capi/diagnostics");
    expect(r.status).toBe(200);
    expect(r.data.duplicatePurchases).toBe(0);
    expect(r.data.purchaseRows).toBeGreaterThan(0);
  });
});

describe("Content-Security-Policy", () => {
  it("allows Meta's Pixel origins on the storefront only", async () => {
    const cfg = (await import("../next.config")).default;
    const rules = await cfg.headers!();
    const cspFor = (path: string) => {
      let v = "";
      for (const r of rules) {
        const prefix = r.source.replace("/:path*", "");
        if (r.source === "/:path*" || path === r.source || (r.source.endsWith("/:path*") && path.startsWith(prefix + "/"))) {
          const h = r.headers.find((x) => x.key === "Content-Security-Policy");
          if (h) v = h.value;
        }
      }
      return v;
    };
    expect(cspFor("/products")).toContain("https://connect.facebook.net");
    expect(cspFor("/products")).toContain("img-src 'self' data: blob: https://www.facebook.com");
    expect(cspFor("/admin")).not.toContain("facebook");
    expect(cspFor("/admin/orders")).not.toContain("facebook");
    expect(cspFor("/api/v1/orders")).not.toContain("facebook");
  });
});
