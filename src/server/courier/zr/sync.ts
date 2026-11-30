import "server-only";
import { and, asc, eq, ilike, inArray, isNotNull, or, sql } from "drizzle-orm";
import { getDb } from "../../db/client";
import { orders } from "../../db/schema";
import { courierTransfers } from "../../db/schema-finance";
import { syncErrors, syncRuns } from "../../db/schema-system";
import { AppError } from "../../lib/errors";
import { log } from "../../lib/logger";
import { recordTransfer } from "../../finance/courier-ledger";
import type { AuditActor } from "../../services/audit";
import { ingestCourierEvent } from "../events";
import { ZrClient, type ZrClientOptions } from "./client";
import { zrCredentials } from "./provider";
import type { ZrParcel, ZrStateHistoryEntry } from "./schemas";

/*
 * ZR Express polling (READ-ONLY). Dormant until OUR credentials are entered.
 *
 * Parcels: open orders that carry a ZR tracking number → GET /parcels/{tracking}
 * → when its state changed, GET /parcels/{id}/state-history → one raw courier
 * event per history entry (idempotent on the history id). A return parcel
 * (returnParcelId, isReturn = true — ZR's return model, see progress doc §0.7)
 * is followed too and linked to the same order.
 *
 * Payments: supplier payments are stored RAW as transfers (source = api,
 * "à vérifier"); they are NEVER allocated to orders automatically and their
 * undocumented fields are never booked (field interpretations, M1).
 */

const POLLED: (typeof orders.$inferSelect.status)[] = ["packed", "shipped", "in_transit", "out_for_delivery", "return_in_progress", "delivered"];

async function run<T>(scope: string, trigger: string, actor: AuditActor, c: ZrClient, fn: () => Promise<{ read: number; written: number; summary: Record<string, unknown>; result: T }>) {
  const db = await getDb();
  const [r] = await db.insert(syncRuns).values({ provider: "zr_express", scope, trigger, startedBy: actor.id }).returning({ id: syncRuns.id });
  try {
    const out = await fn();
    await db.update(syncRuns).set({ status: "succeeded", apiCalls: c.calls, itemsRead: out.read, itemsWritten: out.written, summary: out.summary, finishedAt: new Date() }).where(eq(syncRuns.id, r.id));
    return out.result;
  } catch (err) {
    const e = err instanceof AppError ? err : new AppError("UPSTREAM_ERROR", (err as Error).message);
    await db.insert(syncErrors).values({ syncRunId: r.id, category: String(e.details?.category ?? "unknown"), message: e.message.slice(0, 500) });
    await db.update(syncRuns).set({ status: "failed", apiCalls: c.calls, errorCount: 1, finishedAt: new Date() }).where(eq(syncRuns.id, r.id));
    throw e;
  }
}

async function requireClient(opts?: ZrClientOptions) {
  const creds = await zrCredentials();
  if (!creds) throw new AppError("NOT_CONFIGURED", "ZR Express credentials are not configured");
  return new ZrClient(creds, opts);
}

/** History entries → courier events (oldest first). */
async function ingestHistory(orderId: string, parcel: ZrParcel, history: ZrStateHistoryEntry[]) {
  const counts: Record<string, number> = {};
  const sorted = [...history].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  for (const h of sorted) {
    if (!h.newState) continue;
    const situation = [...(h.situations ?? [])].sort((a, b) => Date.parse(a.createdAt ?? "") - Date.parse(b.createdAt ?? ""))?.at(-1);
    const r = await ingestCourierEvent({
      provider: "zr_express",
      source: "api",
      orderId,
      trackingNumber: parcel.trackingNumber ?? null,
      externalParcelId: parcel.id,
      externalEventId: h.id,
      stateId: h.newState.id,
      stateName: h.newState.name ?? null,
      stateLabel: h.newState.description ?? null,
      previousStateName: h.previousState?.name ?? null,
      situationSlug: situation?.situationSlug ?? null,
      situationLabel: situation?.situationName ?? null,
      isReturn: parcel.isReturn ?? null,
      parcelType: parcel.type ?? null,
      occurredAt: new Date(h.createdAt),
      raw: h,
    });
    const k = r.duplicate ? "duplicate" : (r.result ?? "stored");
    counts[k] = (counts[k] ?? 0) + 1;
  }
  return counts;
}

export async function syncZrParcels(trigger: "cron" | "manual", actor: AuditActor, opts: ZrClientOptions & { limit?: number } = {}) {
  const c = await requireClient(opts);
  const db = await getDb();
  return run("parcels", trigger, actor, c, async () => {
    const due = await db
      .select()
      .from(orders)
      .where(
        and(
          isNotNull(orders.trackingNumber),
          inArray(orders.status, POLLED),
          or(eq(orders.courierProvider, "zr_express"), ilike(orders.carrier, "zr%")),
          // delivered orders keep being followed for 45 days (cash milestones, late returns)
          or(sql`${orders.status} <> 'delivered'`, sql`${orders.deliveredAt} > now() - interval '45 days'`),
        ),
      )
      .orderBy(asc(sql`coalesce(${orders.courierUpdatedAt}, 'epoch'::timestamptz)`))
      .limit(Math.min(opts.limit ?? 200, 1000));
    const totals: Record<string, number> = {};
    let read = 0;
    let unchanged = 0;
    const notFound: string[] = [];
    for (const o of due) {
      let parcel: ZrParcel;
      try {
        parcel = await c.getParcelByTracking(o.trackingNumber!);
      } catch (err) {
        if (err instanceof AppError && err.details?.status === 404) {
          notFound.push(o.number);
          continue;
        }
        throw err;
      }
      read++;
      const followed = [parcel];
      if (parcel.returnParcelId) {
        try {
          followed.push(await c.getParcelByTracking(parcel.returnParcelId));
        } catch (err) {
          log.warn("zr_return_parcel_unavailable", { order: o.number, err });
        }
      }
      for (const p of followed) {
        // no state change since the last poll of this parcel → skip the history call
        if (p.id === o.courierParcelId && p.state?.name === o.courierStateName && p.lastStateUpdateAt && o.courierUpdatedAt && Date.parse(p.lastStateUpdateAt) <= o.courierUpdatedAt.getTime()) {
          unchanged++;
          continue;
        }
        const counts = await ingestHistory(o.id, p, await c.getStateHistory(p.id));
        for (const [k, n] of Object.entries(counts)) totals[k] = (totals[k] ?? 0) + n;
      }
    }
    return { read, written: Object.values(totals).reduce((s, n) => s + n, 0), summary: { orders: due.length, unchanged, notFound, results: totals }, result: { orders: due.length, parcels: read, unchanged, notFound, results: totals } };
  });
}

/**
 * Supplier payments → courier_transfers (source "api", "à vérifier"). Never
 * allocated automatically; amounts are rounded to whole dinars (DZD integer
 * money) and the raw payload is kept for verification.
 */
export async function syncZrPayments(trigger: "cron" | "manual", actor: AuditActor, opts: ZrClientOptions & { pages?: number } = {}) {
  const c = await requireClient(opts);
  const db = await getDb();
  return run("payments", trigger, actor, c, async () => {
    let read = 0;
    let created = 0;
    let skipped = 0;
    for (let pageNumber = 1; pageNumber <= (opts.pages ?? 5); pageNumber++) {
      const r = await c.searchSupplierPayments({ pageSize: 100, pageNumber });
      for (const p of r.items ?? []) {
        read++;
        const [exists] = await db.select({ id: courierTransfers.id }).from(courierTransfers).where(and(eq(courierTransfers.provider, "zr_express"), eq(courierTransfers.externalId, p.id)));
        const amount = Math.round(Number(p.amount ?? 0));
        if (exists || !(amount > 0) || !p.createdAt) {
          skipped++;
          continue;
        }
        await db.transaction((tx) =>
          recordTransfer(
            tx,
            {
              provider: "zr_express",
              transferDate: p.createdAt!.slice(0, 10),
              receivedAt: p.acceptedAt ? new Date(p.acceptedAt) : null,
              amount,
              kind: "unknown",
              externalId: p.id,
              externalRef: p.referenceId ?? null,
              externalStatusRaw: p.status ?? null,
              source: "api",
              raw: p,
              verificationStatus: "pending_verification",
              evidenceType: "zr_api",
              evidenceRef: p.referenceId ?? p.id,
              note: "Importé depuis l’API ZR Express — à vérifier avant affectation",
            },
            actor,
          ),
        );
        created++;
      }
      if (!r.hasNext) break;
    }
    return { read, written: created, summary: { created, skipped }, result: { read, created, skipped } };
  });
}
