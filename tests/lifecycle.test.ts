import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { freshDb } from "./helpers";
import { adminClient, advance, DELIVERED_PATH, placeOrder, setStatus } from "./m1-helpers";
import * as adminOrder from "@/app/api/v1/admin/orders/[number]/route";
import * as productCostsRoute from "@/app/api/v1/admin/finance/product-costs/route";
import { orders, productVariants } from "@/server/db/schema";
import { orderCostSnapshots } from "@/server/db/schema-finance";
import { exportOrdersCsv, stageOf, TRANSITIONS } from "@/server/services/orders";
import { ORDER_STATUS_VALUES } from "@/lib/domain";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());

const row = async (number: string) => (await db.select().from(orders).where(eq(orders.number, number)))[0];

describe("order lifecycle (M1)", () => {
  it("every status has a transition entry and a customer stage", () => {
    for (const s of ORDER_STATUS_VALUES) {
      expect(TRANSITIONS[s]).toBeDefined();
      expect(["processing", "shipped", "delivered", "cancelled"]).toContain(stageOf(s));
    }
    expect(stageOf("in_transit")).toBe("shipped");
    expect(stageOf("return_in_progress")).toBe("cancelled");
    expect(TRANSITIONS.returned).toEqual([]);
    expect(TRANSITIONS.cancelled).toEqual([]);
    // settled is a financial state, never an order status
    expect(ORDER_STATUS_VALUES as readonly string[]).not.toContain("settled");
  });

  it("delivery goes through in transit, stamps shipped_at and opens the settlement (awaiting transfer)", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("jumpcore-1000-starter");
    expect((await row(order.number)).settlementStatus).toBe("not_applicable");
    await advance(admin, order.number, ["confirmed", "packed", "shipped", "in_transit", "out_for_delivery", "delivered"]);
    const o = await row(order.number);
    expect(o.status).toBe("delivered");
    expect(o.shippedAt).toBeInstanceOf(Date);
    expect(o.deliveredAt).toBeInstanceOf(Date);
    // delivered ≠ paid to us: settlement is a separate axis
    expect(o.settlementStatus).toBe("awaiting_transfer");
    // customer-side flag unchanged (cash handed to the courier)
    expect(o.paymentStatus).toBe("paid");
  });

  it("a return in progress does not restock; returned restocks exactly once and closes settlement", async () => {
    const admin = await adminClient();
    const { order, product } = await placeOrder("gripdash-phone-mount", 2);
    const stock = async () => (await db.select({ s: productVariants.stock }).from(productVariants).where(eq(productVariants.id, product.variants[0].id)))[0].s;
    const before = await stock();
    await advance(admin, order.number, ["confirmed", "packed", "shipped", "return_in_progress"]);
    expect(await stock()).toBe(before);
    await advance(admin, order.number, ["returned"]);
    expect(await stock()).toBe(before + 2);
    const o = await row(order.number);
    expect(o.returnedAt).toBeInstanceOf(Date);
    expect(o.settlementStatus).toBe("not_applicable");
    expect((await setStatus(admin, order.number, "delivered")).data.error.code).toBe("INVALID_TRANSITION");
  });

  it("a delivered order sent back leaves the settlement axis", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("lumencore-led-pair");
    await advance(admin, order.number, [...DELIVERED_PATH, "return_in_progress"]);
    expect((await row(order.number)).settlementStatus).toBe("not_applicable");
  });

  it("the admin order view lists the new transitions", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("snowfoam-cannon-lance");
    await advance(admin, order.number, ["confirmed", "packed", "shipped"]);
    const r = await admin.call(adminOrder.GET, "GET", `/api/v1/admin/orders/${order.number}`, { params: { number: order.number } });
    expect(r.data.order.allowedTransitions).toEqual(["in_transit", "out_for_delivery", "delivered", "return_in_progress", "returned"]);
  });

  it("costs are frozen at confirmation; later cost changes never rewrite them", async () => {
    const admin = await adminClient();
    const { order, product } = await placeOrder("jumpcore-1000-starter");
    const add = (unitCost: number, validFrom: Date) =>
      admin.call(productCostsRoute.POST, "POST", "/api/v1/admin/finance/product-costs", {
        body: { productId: product.id, variantId: null, unitCost, packagingCost: 50, handlingCost: null, validFrom: validFrom.toISOString() },
      });
    expect((await add(4000, new Date(Date.now() - 86_400_000))).status).toBe(201);
    await advance(admin, order.number, ["confirmed"]);
    expect((await add(9999, new Date(Date.now() - 1000))).status).toBe(201);
    await advance(admin, order.number, ["packed"]);
    const o = await row(order.number);
    const snaps = await db.select().from(orderCostSnapshots).where(eq(orderCostSnapshots.orderId, o.id));
    expect(snaps).toHaveLength(1);
    expect(snaps[0]).toMatchObject({ unitCost: 4000, packagingCost: 50, handlingCost: null, trigger: "confirmed" });
  });

  it("an order without any known cost is snapshotted as missing (null), not zero", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("lumencore-led-pair");
    await advance(admin, order.number, ["confirmed"]);
    const o = await row(order.number);
    const [snap] = await db.select().from(orderCostSnapshots).where(eq(orderCostSnapshots.orderId, o.id));
    expect(snap.unitCost).toBeNull();
    expect(snap.productCostId).toBeNull();
  });

  it("the French CSV export uses the shared labels for new statuses", async () => {
    const admin = await adminClient();
    const { order } = await placeOrder("gripdash-phone-mount");
    await advance(admin, order.number, ["confirmed", "packed", "shipped", "in_transit"]);
    const body = await exportOrdersCsv({ status: "in_transit" });
    expect(body).toContain(`"${order.number}"`);
    expect(body).toContain('"En transit"');
    expect(body).not.toMatch(/in_transit/);
  });
});
