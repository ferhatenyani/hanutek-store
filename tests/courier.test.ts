import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { Client, freshDb } from "./helpers";
import { adminClient, advance, mockFetch, placeOrder, staffClient, TEST_API_KEY, TEST_TENANT, zrWorkflowFixture } from "./m1-helpers";
import * as zrCreds from "@/app/api/v1/admin/integrations/zr-express/route";
import * as catalogRoute from "@/app/api/v1/admin/courier/catalog/route";
import * as mappingsRoute from "@/app/api/v1/admin/courier/mappings/route";
import * as eventsRoute from "@/app/api/v1/admin/courier/events/route";
import { orders } from "@/server/db/schema";
import { integrationSecrets } from "@/server/db/schema-system";
import { courierCatalogVersions, courierEvents } from "@/server/db/schema-courier";
import { activateTemplate, decide, resolveMapping, type MappingRule } from "@/server/courier/mapping";
import { ZrClient } from "@/server/courier/zr/client";
import { syncZrCatalog } from "@/server/courier/zr/provider";
import { ingestCourierEvent, type CourierEventInput } from "@/server/courier/events";
import { TRANSITIONS } from "@/server/services/orders";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());

const fixture = zrWorkflowFixture();
const wf = fixture.items[0];
const fullCatalog = {
  states: new Set(wf.states.map((s) => s.name)),
  situations: new Set(wf.states.flatMap((s) => (s.situations ?? []).map((x) => x.slug))),
};

describe("mapping template activation (pure)", () => {
  it("activates only values present in the catalogue; ZR pre-confirmation states stay unmapped", () => {
    const a = activateTemplate(fullCatalog);
    expect(a.inactiveTemplateRules).toEqual([]);
    expect(a.unmappedStates).toEqual(expect.arrayContaining(["commande_recue", "en_traitement", "appel_confirmation", "remboursement_reinjecte", "en_attente_dechange"]));
    expect(a.unmappedStates).not.toContain("livre");
    const livre = a.rules.find((r) => r.stateName === "livre" && r.isReturn === false)!;
    expect(livre).toMatchObject({ internalStatus: "delivered", parcelType: "standard", fromTemplate: true });
  });

  it("a template rule whose value is absent from OUR catalogue stays inactive (never invented)", () => {
    const states = new Set(fullCatalog.states);
    states.delete("encaisse");
    const situations = new Set(fullCatalog.situations);
    situations.delete("commune_erronee");
    const a = activateTemplate({ states, situations });
    expect(a.inactiveTemplateRules).toEqual(expect.arrayContaining(["state:encaisse", "situation:commune_erronee"]));
    expect(a.rules.some((r) => r.stateName === "encaisse")).toBe(false);
  });
});

describe("mapping resolution and safety rules (pure)", () => {
  const rules = activateTemplate(fullCatalog).rules as MappingRule[];
  const r = (ev: Parameters<typeof resolveMapping>[0]) => resolveMapping(ev, rules, fullCatalog);

  it("maps official values; encaisse/recouvert are only 'delivered'", () => {
    expect(r({ stateName: "vers_wilaya", isReturn: false, parcelType: "standard" }).status).toBe("in_transit");
    expect(r({ stateName: "recouvert", isReturn: false, parcelType: "standard" }).status).toBe("delivered");
    expect(r({ stateName: "vers_wilaya", isReturn: true, parcelType: "standard" }).status).toBe("return_in_progress");
    expect(r({ stateName: "recupere_par_fournisseur", isReturn: true, parcelType: "standard" }).status).toBe("returned");
  });

  it("a failed delivery attempt (back at office after 'sortie en livraison') is in transit + flagged", () => {
    const res = r({ stateName: "confirme_au_bureau", previousStateName: "sortie_en_livraison", isReturn: false, parcelType: "standard" });
    expect(res).toMatchObject({ status: "in_transit", failedAttempt: true });
  });

  it("situations give outcome reasons only from official slugs", () => {
    expect(r({ stateName: "sortie_en_livraison", situationSlug: "ne_repond_pas_2", isReturn: false, parcelType: "standard" })).toMatchObject({ reason: "unreachable", status: "out_for_delivery" });
    expect(r({ stateName: "sortie_en_livraison", situationSlug: "commande_anullee", isReturn: false, parcelType: "standard" }).reason).toBe("cancelled_by_customer");
    expect(r({ stateName: "sortie_en_livraison", situationSlug: "sms_envoye", isReturn: false, parcelType: "standard" }).reason).toBeNull();
  });

  it("unknown values are preserved as unknown_value; out-of-scope values are unmapped", () => {
    expect(r({ stateName: "refuse_par_client", isReturn: false }).result).toBe("unknown_value");
    expect(r({ stateName: "livre", situationSlug: "refus", isReturn: false }).result).toBe("unknown_value");
    expect(r({ stateName: "livre", isReturn: false, parcelType: "exchange" }).result).toBe("unmapped");
    expect(r({ stateName: "commande_recue", isReturn: false, parcelType: "standard" }).result).toBe("unmapped");
  });

  it("decide(): only allowed transitions, never backwards on older events", () => {
    const now = new Date("2026-11-20T10:00:00Z");
    const mapped = r({ stateName: "livre", isReturn: false, parcelType: "standard" });
    expect(decide(mapped, "out_for_delivery", TRANSITIONS, now, null)).toEqual({ result: "applied", apply: "delivered" });
    expect(decide(mapped, "confirmed", TRANSITIONS, now, null).result).toBe("blocked_transition");
    expect(decide(mapped, "delivered", TRANSITIONS, now, null).result).toBe("no_change");
    // a step already passed (history replay on first poll) is not a review item
    const confirmed = { ...mapped, status: "confirmed" as const };
    expect(decide(confirmed, "shipped", TRANSITIONS, now, null).result).toBe("no_change");
    expect(decide(confirmed, "returned", TRANSITIONS, now, null).result).toBe("no_change");    expect(decide(mapped, "out_for_delivery", TRANSITIONS, now, new Date("2026-11-21T00:00:00Z")).result).toBe("stale");
  });
});

describe("ZR Express client (mocked HTTP — live API NOT validated)", () => {
  const creds = { tenantId: TEST_TENANT, apiKey: TEST_API_KEY, baseUrl: "https://api.zrexpress.app/api/v1" };

  it("sends X-Tenant / X-Api-Key and retries 429 then 5xx before succeeding", async () => {
    let n = 0;
    const m = mockFetch({
      "POST /workflows/search": () => (++n === 1 ? { status: 429, json: {} } : n === 2 ? { status: 503, json: {} } : { json: { items: fixture.items, hasNext: false } }),
    });
    const c = new ZrClient(creds, { fetch: m.fetch, sleep: async () => {} });
    const wfs = await c.searchWorkflows();
    expect(wfs[0].states?.length).toBe(wf.states.length);
    expect(m.calls).toHaveLength(3);
    expect(m.calls[0].headers).toMatchObject({ "X-Tenant": TEST_TENANT, "X-Api-Key": TEST_API_KEY });
  });

  it("maps auth failures and unexpected shapes to UPSTREAM_ERROR without leaking the key", async () => {
    const auth = new ZrClient(creds, { fetch: mockFetch({ "POST /workflows/search": () => ({ status: 401, json: {} }) }).fetch, sleep: async () => {} });
    await expect(auth.searchWorkflows()).rejects.toMatchObject({ code: "UPSTREAM_ERROR" });
    const bad = new ZrClient(creds, { fetch: mockFetch({ "POST /workflows/search": () => ({ json: { items: [{ nope: true }] } }) }).fetch, sleep: async () => {} });
    const err = await bad.searchWorkflows().catch((e) => e);
    expect(err.code).toBe("UPSTREAM_ERROR");
    expect(String(err.message)).not.toContain(TEST_API_KEY);
  });
});

describe("ZR credentials, catalogue sync and event ingestion (DB)", () => {
  it("staff cannot manage integrations; credentials are encrypted and never returned", async () => {
    const staff = await staffClient(db);
    expect((await staff.call(zrCreds.GET, "GET", "/api/v1/admin/integrations/zr-express")).status).toBe(403);
    const admin = await adminClient();
    const before = await admin.call(zrCreds.GET, "GET", "/api/v1/admin/integrations/zr-express");
    expect(before.data.status).toMatchObject({ configured: false });
    const put = await admin.call(zrCreds.PUT, "PUT", "/api/v1/admin/integrations/zr-express", { body: { tenantId: TEST_TENANT, apiKey: TEST_API_KEY } });
    expect(put.status).toBe(200);
    expect(put.data.status).toMatchObject({ configured: true, tenantId: TEST_TENANT });
    expect(JSON.stringify(put.data)).not.toContain(TEST_API_KEY);
    expect(put.data.credentials[0]).toMatchObject({ kind: "api_key", configured: true, last4: TEST_API_KEY.slice(-4) });
    const [stored] = await db.select().from(integrationSecrets).where(eq(integrationSecrets.provider, "zr_express"));
    expect(stored.ciphertext).not.toContain(TEST_API_KEY);
    expect(JSON.stringify(stored)).not.toContain(TEST_API_KEY);
  });

  it("no ZR states exist before the first sync; sync stores OUR catalogue once (hash-versioned)", async () => {
    const admin = await adminClient();
    expect((await admin.call(catalogRoute.GET, "GET", "/api/v1/admin/courier/catalog")).data.catalog).toBeNull();
    const m = mockFetch({ "POST /workflows/search": () => ({ json: { items: fixture.items, hasNext: false } }) });
    const first = await syncZrCatalog({ id: null }, "manual", { fetch: m.fetch });
    expect(first).toMatchObject({ created: true, version: 1 });
    expect(first.activation?.inactiveTemplateRules).toEqual([]);
    const again = await syncZrCatalog({ id: null }, "manual", { fetch: m.fetch });
    expect(again.created).toBe(false);
    const versions = await db.select().from(courierCatalogVersions);
    expect(versions).toHaveLength(1);
    expect(versions[0].tenantRef).toBe(TEST_TENANT);
    const cat = await admin.call(catalogRoute.GET, "GET", "/api/v1/admin/courier/catalog");
    expect(cat.data.states.map((s: { name: string }) => s.name)).toContain("sortie_en_livraison");
    const maps = await admin.call(mappingsRoute.GET, "GET", "/api/v1/admin/courier/mappings");
    expect(maps.data.version.version).toBe(1);
    expect(maps.data.rules.length).toBeGreaterThan(10);
  });

  it("mapping edits accept only catalogue values", async () => {
    const admin = await adminClient();
    const bad = await admin.call(mappingsRoute.PUT, "PUT", "/api/v1/admin/courier/mappings", {
      body: { note: "test", rules: [{ kind: "state", stateName: "refuse", internalStatus: "returned" }] },
    });
    expect(bad.status).toBe(422);
    expect(bad.data.error.fields["rules.0.stateName"]).toBe("not_in_catalog");
  });

  it("ingests raw events: applies allowed statuses, preserves unknown values, ignores duplicates", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("jumpcore-1000-starter");
    const tracking = "ZR-TRK-0001";
    await advance(admin, order.number, ["confirmed", "packed", "shipped"], tracking);
    const base = (stateName: string, at: string, extra: Partial<CourierEventInput> = {}): CourierEventInput => {
      const st = wf.states.find((s) => s.name === stateName);
      return {
        provider: "zr_express",
        source: "api",
        trackingNumber: tracking,
        externalParcelId: "parcel-1",
        stateId: st?.id ?? "00000000-0000-0000-0000-000000000000",
        stateName,
        stateLabel: st?.description ?? null,
        isReturn: false,
        parcelType: "standard",
        occurredAt: new Date(at),
        raw: { stateName },
        ...extra,
      };
    };
    expect((await ingestCourierEvent(base("vers_wilaya", "2026-11-20T08:00:00Z"))).result).toBe("applied");
    expect((await ingestCourierEvent(base("vers_wilaya", "2026-11-20T08:00:00Z"))).duplicate).toBe(true);
    expect((await ingestCourierEvent(base("sortie_en_livraison", "2026-11-21T08:00:00Z", { situationSlug: "ne_repond_pas_1", situationLabel: "Ne répond pas 1" }))).result).toBe("applied");
    // unknown official-looking value: preserved, order untouched
    const unknown = await ingestCourierEvent(base("statut_inconnu", "2026-11-21T09:00:00Z"));
    expect(unknown.result).toBe("unknown_value");
    // older event after a newer applied one: stale
    expect((await ingestCourierEvent(base("dispatch", "2026-11-19T08:00:00Z"))).result).toBe("stale");
    expect((await ingestCourierEvent(base("livre", "2026-11-22T08:00:00Z"))).result).toBe("applied");

    const [o] = await db.select().from(orders).where(eq(orders.number, order.number));
    expect(o.status).toBe("delivered");
    expect(o.settlementStatus).toBe("awaiting_transfer"); // livre never settles anything
    expect(o.courierStateName).toBe("livre");
    expect(o.courierStateLabel).toBe("Livré");
    expect(o.issueReason).toBe("unreachable");
    const evs = await db.select().from(courierEvents).where(eq(courierEvents.orderId, o.id));
    expect(evs).toHaveLength(5);
    const kept = evs.find((e) => e.stateName === "statut_inconnu")!;
    expect(kept).toMatchObject({ mappingResult: "unknown_value", stateName: "statut_inconnu" });

    const queue = await admin.call(eventsRoute.GET, "GET", "/api/v1/admin/courier/events", { query: { result: "unknown_value,unmapped,blocked_transition" } });
    expect(queue.data.items.map((e: { stateName: string }) => e.stateName)).toContain("statut_inconnu");
  });

  it("a mapped status that the lifecycle does not allow is blocked, never forced", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("gripdash-phone-mount");
    await advance(admin, order.number, ["confirmed"]);
    await db.update(orders).set({ trackingNumber: "ZR-TRK-0002" }).where(eq(orders.number, order.number));
    const res = await ingestCourierEvent({
      provider: "zr_express",
      source: "api",
      trackingNumber: "ZR-TRK-0002",
      externalParcelId: "parcel-2",
      stateId: null,
      stateName: "livre",
      stateLabel: "Livré",
      isReturn: false,
      parcelType: "standard",
      occurredAt: new Date("2026-11-22T08:00:00Z"),
      raw: {},
    });
    expect(res.result).toBe("blocked_transition");
    const [o] = await db.select().from(orders).where(eq(orders.number, order.number));
    expect(o.status).toBe("confirmed");
  });

  it("anonymous callers get nothing", async () => {
    expect((await new Client().call(eventsRoute.GET, "GET", "/api/v1/admin/courier/events")).status).toBe(401);
  });
});
