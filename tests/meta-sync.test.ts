import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb } from "./helpers";
import { adminClient, advance, mockFetch, placeOrder, TEST_API_KEY, TEST_TENANT, zrWorkflowFixture } from "./m1-helpers";
import * as tokenRoute from "@/app/api/v1/admin/integrations/meta/token/route";
import * as adAccounts from "@/app/api/v1/admin/finance/ad-accounts/route";
import * as accountCurrency from "@/app/api/v1/admin/finance/ad-accounts/[id]/currency/route";
import * as insightsRoute from "@/app/api/v1/admin/marketing/insights/route";
import * as syncRunsRoute from "@/app/api/v1/admin/marketing/sync-runs/route";
import * as zrCreds from "@/app/api/v1/admin/integrations/zr-express/route";
import { categorize, MetaApiError, parseUsage } from "@/server/meta/client";
import { decimal4, minorToMajor, pickAction } from "@/server/meta/schemas";
import { derived } from "@/server/meta/insights";
import { syncAccounts, syncEntities, syncInsights } from "@/server/meta/sync";
import { syncZrCatalog } from "@/server/courier/zr/provider";
import { syncZrParcels, syncZrPayments } from "@/server/courier/zr/sync";
import { JOBS } from "@/server/jobs/registry";
import { metaAdAccounts, metaCampaigns, metaInsightSnapshots, metaInsightsDaily } from "@/server/db/schema-meta";
import { syncErrors, syncRuns } from "@/server/db/schema-system";
import { orders } from "@/server/db/schema";
import { courierEvents } from "@/server/db/schema-courier";
import { courierTransfers, transferAllocations } from "@/server/db/schema-finance";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());
afterEach(() => vi.unstubAllGlobals());

const V = "/v24.0";
const ACT = "act_1234567890";
const TOKEN = "EAAB-system-user-token-0123456789";
const SYSTEM = { id: null };

describe("Marketing API helpers (pure)", () => {
  it("usage headers → highest utilisation and regain time", () => {
    const h = new Headers({
      "x-business-use-case-usage": JSON.stringify({ "123": [{ type: "ads_insights", call_count: 40, total_cputime: 92, total_time: 10, estimated_time_to_regain_access: 2 }] }),
      "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 12, reset_time_duration: 0 }),
    });
    expect(parseUsage(h)).toEqual({ maxPct: 92, regainSec: 120 });
    expect(parseUsage(new Headers())).toEqual({ maxPct: 0, regainSec: 0 });
  });

  it("error taxonomy", () => {
    expect(categorize(400, { message: "x", code: 190 })).toBe("auth");
    expect(categorize(403, { message: "x", code: 200 })).toBe("permission");
    expect(categorize(400, { message: "x", code: 17 })).toBe("rate_limit");
    expect(categorize(400, { message: "x", code: 80004 })).toBe("rate_limit");
    expect(categorize(400, { message: "x", code: 100 })).toBe("validation");
    expect(categorize(500, null)).toBe("upstream");
  });

  it("budgets are minor units; spend is kept as an exact decimal; overlapping action types are not double counted", () => {
    expect(minorToMajor("5000", "USD")).toBe("50.00");
    expect(minorToMajor("7", "EUR")).toBe("0.07");
    expect(minorToMajor("1500", "JPY")).toBe("1500");
    expect(minorToMajor(null, "USD")).toBeNull();
    expect(decimal4("12.345678")).toBe("12.3457");
    expect(decimal4("3")).toBe("3.0000");
    expect(decimal4("0.99995")).toBe("1.0000");
    const actions = [
      { action_type: "offsite_conversion.fb_pixel_purchase", value: "3" },
      { action_type: "purchase", value: "3" },
      { action_type: "omni_purchase", value: "3" },
    ];
    expect(pickAction(actions, "purchase")).toBe("3");
  });

  it("derived metrics never divide by zero", () => {
    const d = derived({ spendAcct: "0", impressions: 0, clicks: 0, linkClicks: 0, landingPageViews: 0, viewContent: 0, addToCart: 0, initiateCheckout: 0, purchases: 0, purchaseValueAcct: "0" });
    expect(d.ctr).toBeNull();
    expect(d.cpaMeta).toBeNull();
    expect(d.roasMeta).toBeNull();
    const e = derived({ spendAcct: "100", impressions: 10_000, clicks: 200, linkClicks: 150, landingPageViews: 120, viewContent: 90, addToCart: 30, initiateCheckout: 10, purchases: 5, purchaseValueAcct: "250" });
    expect(e).toMatchObject({ ctr: 0.02, cpc: 0.5, cpm: 10, cpaMeta: 20, roasMeta: 2.5 });
  });
});

const insightRow = (ad: string, date: string, spend: string, purchases: string) => ({
  ad_id: ad,
  adset_id: "2001",
  campaign_id: "3001",
  date_start: date,
  date_stop: date,
  spend,
  impressions: "1000",
  reach: "800",
  frequency: "1.25",
  clicks: "40",
  inline_link_clicks: "30",
  actions: [
    { action_type: "omni_purchase", value: purchases },
    { action_type: "purchase", value: purchases },
    { action_type: "omni_add_to_cart", value: "6" },
    { action_type: "landing_page_view", value: "25" },
  ],
  action_values: [{ action_type: "omni_purchase", value: "120.50" }],
});

function graph(over: Record<string, (body: unknown, url: URL) => { status?: number; json?: unknown; headers?: Record<string, string> }> = {}) {
  return mockFetch({
    [`GET ${V}/me`]: () => ({ json: { id: "999", name: "hanutek-system-user" } }),
    [`GET ${V}/me/permissions`]: () => ({ json: { data: [{ permission: "ads_read", status: "granted" }, { permission: "business_management", status: "granted" }] } }),
    [`GET ${V}/${ACT}`]: () => ({ json: { id: ACT, account_id: "1234567890", name: "Compte principal", currency: "EUR", timezone_name: "Africa/Algiers", account_status: 1 } }),
    [`GET ${V}/${ACT}/campaigns`]: (_b, url) =>
      url.searchParams.get("after") === "c2"
        ? { json: { data: [{ id: "3002", name: "Retargeting", status: "PAUSED", daily_budget: "1500" }], paging: { cursors: { after: "c3" } } } }
        : { json: { data: [{ id: "3001", name: "Prospection", status: "ACTIVE", daily_budget: "5000", objective: "OUTCOME_SALES" }], paging: { cursors: { after: "c2" }, next: "https://graph.facebook.com/next?access_token=SHOULD_NOT_BE_FOLLOWED" } } },
    [`GET ${V}/${ACT}/adsets`]: () => ({ json: { data: [{ id: "2001", name: "Alger 25-44", campaign_id: "3001", status: "ACTIVE" }] } }),
    [`GET ${V}/${ACT}/ads`]: () => ({ json: { data: [{ id: "1001", name: "Vidéo A", adset_id: "2001", campaign_id: "3001", status: "ACTIVE", creative: { id: "4001" } }] } }),
    [`GET ${V}/${ACT}/adcreatives`]: () => ({ json: { data: [{ id: "4001", title: "Dash cam", body: "Livraison partout" }] } }),
    [`GET ${V}/${ACT}/insights`]: () => ({ json: { data: [insightRow("1001", "2026-11-20", "10.5", "2"), insightRow("1001", "2026-11-21", "12.25", "1")] } }),
    ...over,
  });
}

describe("Meta sync (mocked Graph API — live sync NOT validated)", () => {
  it("validates the token (ads_read required) and stores it encrypted; never returned", async () => {
    const admin = await adminClient();
    vi.stubGlobal("fetch", graph({ [`GET ${V}/me/permissions`]: () => ({ json: { data: [{ permission: "ads_management", status: "declined" }] } }) }).fetch);
    const bad = await admin.call(tokenRoute.PUT, "PUT", "/x", { body: { token: TOKEN } });
    expect(bad.status).toBe(422);
    expect(bad.data.error.fields.token).toBe("missing_scope");
    vi.stubGlobal("fetch", graph().fetch);
    const ok = await admin.call(tokenRoute.PUT, "PUT", "/x", { body: { token: TOKEN } });
    expect(ok.status).toBe(200);
    expect(ok.data.token).toMatchObject({ metaUserId: "999", scopes: ["ads_read", "business_management"] });
    expect(JSON.stringify(ok.data)).not.toContain(TOKEN);
  });

  it("accounts: Meta-reported currency is recorded; the admin's currency is never overwritten", async () => {
    const admin = await adminClient();
    const acc = (await admin.call(adAccounts.POST, "POST", "/x", { body: { metaAccountId: ACT, name: "Principal" } })).data.account;
    await admin.call(accountCurrency.POST, "POST", "/x", { params: { id: acc.id }, body: { currency: "USD", effectiveFrom: "2026-01-01" } });
    const m = graph();
    const r = await syncAccounts("manual", SYSTEM, { fetch: m.fetch });
    expect(r.currencyMismatch).toEqual([ACT]);
    const [row] = await db.select().from(metaAdAccounts).where(eq(metaAdAccounts.id, acc.id));
    expect(row).toMatchObject({ configuredCurrency: "USD", metaReportedCurrency: "EUR", timezoneName: "Africa/Algiers", name: "Compte principal" });
    expect(m.calls.every((c) => !c.url.includes(TOKEN) && c.headers.authorization === `Bearer ${TOKEN}`)).toBe(true);
    const list = await admin.call(adAccounts.GET, "GET", "/x");
    expect(list.data.items[0].currencyMismatch).toBe(true);
  });

  it("entities: cursor paging (never the `next` URL), budgets converted from minor units", async () => {
    const m = graph();
    await syncEntities("manual", SYSTEM, { fetch: m.fetch });
    const camps = await db.select().from(metaCampaigns);
    expect(camps.map((c) => [c.id, c.dailyBudgetAcct]).sort()).toEqual([
      ["3001", "50.0000"],
      ["3002", "15.0000"],
    ]);
    expect(m.calls.some((c) => c.url.includes("SHOULD_NOT_BE_FOLLOWED"))).toBe(false);
  });

  it("insights: upsert per ad/day; every sync appends a snapshot (what Meta reported then)", async () => {
    await syncInsights("manual", SYSTEM, { fetch: graph().fetch, from: "2026-11-20", to: "2026-11-21" });
    const revised = graph({ [`GET ${V}/${ACT}/insights`]: () => ({ json: { data: [insightRow("1001", "2026-11-20", "11", "3")] } }) });
    await syncInsights("manual", SYSTEM, { fetch: revised.fetch, from: "2026-11-20", to: "2026-11-20" });
    const day = (await db.select().from(metaInsightsDaily)).find((r) => r.date === "2026-11-20")!;
    expect(day).toMatchObject({ spendAcct: "11.0000", purchases: 3, addToCart: 6, landingPageViews: 25, attributionSetting: "7d_click,1d_view" });
    const snaps = (await db.select().from(metaInsightSnapshots)).filter((s) => s.date === "2026-11-20");
    expect(snaps).toHaveLength(2);
    expect(snaps.map((s) => (s.metrics as { spendAcct: string }).spendAcct).sort()).toEqual(["10.5000", "11.0000"]);
  });

  it("long ranges use an async report (POST → poll → read)", async () => {
    let polls = 0;
    const m = graph({
      [`POST ${V}/${ACT}/insights`]: () => ({ json: { report_run_id: "rr-1" } }),
      [`GET ${V}/rr-1`]: () => ({ json: { id: "rr-1", async_status: ++polls < 2 ? "Job Running" : "Job Completed", async_percent_completion: polls < 2 ? 50 : 100 } }),
      [`GET ${V}/rr-1/insights`]: () => ({ json: { data: [insightRow("1001", "2026-09-01", "5", "0")] } }),
    });
    const r = await syncInsights("manual", SYSTEM, { fetch: m.fetch, from: "2026-08-01", to: "2026-10-31", pollMs: 0, sleep: async () => {} });
    expect(r[ACT].rows).toBe(1);
    expect(polls).toBe(2);
  });

  it("throttling stops the sync as 'partial' with a rate_limit error; auth errors fail the run", async () => {
    const hot = graph({ [`GET ${V}/${ACT}/insights`]: () => ({ json: { data: [] }, headers: { "x-ad-account-usage": JSON.stringify({ acc_id_util_pct: 97 }) } }) });
    await syncInsights("manual", SYSTEM, { fetch: hot.fetch, from: "2026-11-01", to: "2026-11-02" }); // first call succeeds, records usage
    await expect(syncAccounts("manual", SYSTEM, { fetch: hot.fetch, throttlePct: 0 })).rejects.toBeInstanceOf(MetaApiError);
    const expired = graph({ [`GET ${V}/${ACT}/insights`]: () => ({ status: 400, json: { error: { message: "Error validating access token", code: 190, fbtrace_id: "FT1" } } }) });
    await expect(syncInsights("manual", SYSTEM, { fetch: expired.fetch, from: "2026-11-01", to: "2026-11-02", sleep: async () => {} })).rejects.toMatchObject({ category: "auth" });
    const errs = await db.select().from(syncErrors);
    expect(errs.some((e) => e.category === "auth" && e.upstreamRef === "FT1")).toBe(true);
    expect(errs.some((e) => e.category === "rate_limit")).toBe(true);
    const runs = await db.select().from(syncRuns).where(eq(syncRuns.provider, "meta"));
    expect(runs.some((r) => r.status === "partial")).toBe(true);
    expect(runs.some((r) => r.status === "failed")).toBe(true);
  });

  it("insights API: Meta-attributed sums and ratios; freshness listed", async () => {
    const admin = await adminClient();
    const r = await admin.call(insightsRoute.GET, "GET", "/x", { query: { level: "campaign", from: "2026-11-20", to: "2026-11-21" } });
    expect(r.data.basis).toBe("meta_attributed");
    const c = r.data.items.find((i: { key: string }) => i.key === "3001");
    expect(c).toMatchObject({ name: "Prospection", spendAcct: "23.2500", purchases: 4, impressions: 2000, currency: "EUR" });
    expect(c.cpaMeta).toBeCloseTo(5.8125);
    const f = await admin.call(syncRunsRoute.GET, "GET", "/x");
    expect(f.data.freshness.find((x: { scope: string }) => x.scope === "insights_daily")).toMatchObject({ provider: "meta", stale: false });
  });
});

describe("ZR Express polling (mocked ZR API — live NOT validated)", () => {
  const wf = zrWorkflowFixture().items[0];
  const st = (name: string) => {
    const s = wf.states.find((x) => x.name === name)!;
    return { id: s.id, name: s.name, description: s.description };
  };

  it("jobs are skipped while ZR / Meta are not configured", async () => {
    // Meta token exists from the previous block; ZR does not yet
    expect(await JOBS["zr-parcel-sync"]()).toMatchObject({ status: "skipped", reason: "zr_not_configured" });
  });

  it("polls open ZR orders, ingests the raw state history once, follows the return parcel", async () => {
    const admin = await adminClient();
    await admin.call(zrCreds.PUT, "PUT", "/x", { body: { tenantId: TEST_TENANT, apiKey: TEST_API_KEY } });
    await syncZrCatalog(SYSTEM, "manual", { fetch: mockFetch({ "POST /workflows/search": () => ({ json: { items: zrWorkflowFixture().items, hasNext: false } }) }).fetch });

    const delivered = await placeOrder("jumpcore-1000-starter");
    await advance(admin, delivered.order.number, ["confirmed", "packed", "shipped"], "ZR-POLL-1");
    const rto = await placeOrder("gripdash-phone-mount");
    await advance(admin, rto.order.number, ["confirmed", "packed", "shipped"], "ZR-POLL-2");

    let historyCalls = 0;
    const history: Record<string, unknown[]> = {
      "p-1": [
        { id: "h1", createdAt: "2026-11-20T08:00:00Z", previousState: st("confirme_au_bureau"), newState: st("vers_wilaya") },
        { id: "h2", createdAt: "2026-11-21T08:00:00Z", previousState: st("vers_wilaya"), newState: st("sortie_en_livraison") },
        { id: "h3", createdAt: "2026-11-21T15:00:00Z", previousState: st("sortie_en_livraison"), newState: st("livre") },
      ],
      "p-2": [
        { id: "h4", createdAt: "2026-11-20T08:00:00Z", previousState: st("confirme_au_bureau"), newState: st("sortie_en_livraison"), situations: [{ situationSlug: "ne_repond_pas_3", situationName: "Ne répond pas 3", createdAt: "2026-11-20T09:00:00Z" }] },
      ],
      "r-2": [{ id: "h5", createdAt: "2026-11-23T08:00:00Z", previousState: st("vers_wilaya"), newState: st("recupere_par_fournisseur") }],
    };
    const parcels: Record<string, object> = {
      "ZR-POLL-1": { id: "p-1", trackingNumber: "ZR-POLL-1", state: st("livre"), lastStateUpdateAt: "2026-11-21T15:00:00Z", isReturn: false, type: "standard" },
      "ZR-POLL-2": { id: "p-2", trackingNumber: "ZR-POLL-2", state: st("sortie_en_livraison"), lastStateUpdateAt: "2026-11-20T08:00:00Z", isReturn: false, type: "standard", returnParcelId: "r-2" },
      "r-2": { id: "r-2", trackingNumber: "ZR-RET-2", state: st("recupere_par_fournisseur"), lastStateUpdateAt: "2026-11-23T08:00:00Z", isReturn: true, type: "standard" },
    };
    const zr = mockFetch({});
    const f = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const p = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
      const h = /^\/parcels\/([^/]+)\/state-history$/.exec(p);
      if (h) {
        historyCalls++;
        return new Response(JSON.stringify(history[h[1]] ?? []), { status: 200 });
      }
      const g = /^\/parcels\/([^/]+)$/.exec(p);
      if (g && parcels[decodeURIComponent(g[1])]) return new Response(JSON.stringify(parcels[decodeURIComponent(g[1])]), { status: 200 });
      return zr.fetch(input, init);
    }) as typeof fetch;

    const r1 = await syncZrParcels("manual", SYSTEM, { fetch: f });
    expect(r1.orders).toBe(2);
    const get = async (n: string) => (await db.select().from(orders).where(eq(orders.number, n)))[0];
    const o1 = await get(delivered.order.number);
    expect(o1).toMatchObject({ status: "delivered", courierStateName: "livre", settlementStatus: "awaiting_transfer" });
    // the courier's event time, not the poll time, dates the delivery (settlement ageing)
    expect(o1.deliveredAt?.toISOString()).toBe("2026-11-21T15:00:00.000Z");
    const o2 = await get(rto.order.number);
    expect(o2).toMatchObject({ status: "returned", issueReason: "unreachable" });
    // second poll: nothing changed → no new events (state-history skipped or deduplicated)
    const calls = historyCalls;
    const r2 = await syncZrParcels("manual", SYSTEM, { fetch: f });
    expect(r2.results.applied ?? 0).toBe(0);
    expect(historyCalls - calls).toBeLessThanOrEqual(2);
    const evs = await db.select().from(courierEvents).where(eq(courierEvents.orderId, o2.id));
    expect(evs.map((e) => e.externalEventId).sort()).toEqual(["h4", "h5"]);
    expect(evs.find((e) => e.externalEventId === "h5")).toMatchObject({ isReturn: true, mappingResult: "applied", mappedStatus: "returned" });
  });

  it("payments are stored raw as transfers 'à vérifier' and never allocated automatically", async () => {
    const pay = { id: "sp-1", amount: 12500.4, totalParcelsDelivered: 3, labelingAmount: 150, storage: 0, createdAt: "2026-11-24T10:00:00Z", acceptedAt: null, referenceId: "PAY-001", status: "credited" };
    const m = mockFetch({ "POST /supplier-payment/search": () => ({ json: { items: [pay, { ...pay, id: "sp-0", amount: 0 }], hasNext: false } }) });
    expect(await syncZrPayments("manual", SYSTEM, { fetch: m.fetch })).toMatchObject({ created: 1, skipped: 1 });
    expect(await syncZrPayments("manual", SYSTEM, { fetch: m.fetch })).toMatchObject({ created: 0, skipped: 2 });
    const [t] = await db.select().from(courierTransfers).where(eq(courierTransfers.externalId, "sp-1"));
    expect(t).toMatchObject({ amount: 12500, source: "api", verificationStatus: "pending_verification", externalStatusRaw: "credited", externalRef: "PAY-001" });
    expect((t.raw as { labelingAmount: number }).labelingAmount).toBe(150); // kept raw, not booked
    expect(await db.select().from(transferAllocations).where(eq(transferAllocations.transferId, t.id))).toHaveLength(0);
  });
});
