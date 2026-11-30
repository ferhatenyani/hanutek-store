import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "../db/client";
import { orders } from "../db/schema";
import { courierEvents } from "../db/schema-courier";
import { AppError } from "../lib/errors";
import { audit } from "../services/audit";
import { applyTransition, TRANSITIONS } from "../services/orders";
import type { CourierProvider } from "@/lib/domain";
import { activeCatalog, activeMapping, catalogValues } from "./catalog";
import { decide, resolveMapping } from "./mapping";

/*
 * Ingestion of courier events. The courier's values are stored RAW first;
 * the mapping then decides — with the safety rules — whether the internal
 * status changes. Re-ingesting the same event is a no-op (unique keys).
 */

export interface CourierEventInput {
  provider: CourierProvider;
  source: "api" | "webhook";
  /** Resolved order, or found by tracking number. */
  orderId?: string | null;
  trackingNumber: string | null;
  externalParcelId: string | null;
  externalEventId?: string | null;
  stateId: string | null;
  stateName: string | null;
  stateLabel: string | null;
  previousStateName?: string | null;
  situationSlug?: string | null;
  situationLabel?: string | null;
  isReturn?: boolean | null;
  parcelType?: string | null;
  occurredAt: Date;
  raw: unknown;
}

export interface IngestOutcome {
  duplicate: boolean;
  eventId?: string;
  orderNumber?: string | null;
  result?: string;
}

const SYSTEM_ACTOR = { id: null } as const;

export async function ingestCourierEvent(input: CourierEventInput): Promise<IngestOutcome> {
  const db = await getDb();
  const catalog = await activeCatalog(db, input.provider);
  if (!catalog) throw new AppError("NOT_CONFIGURED", "No courier catalogue yet");
  const [values, mapping] = await Promise.all([catalogValues(db, catalog.id), activeMapping(db, input.provider)]);

  return db.transaction(async (tx) => {
    let orderId = input.orderId ?? null;
    if (!orderId && input.trackingNumber) {
      const hits = await tx.select({ id: orders.id }).from(orders).where(eq(orders.trackingNumber, input.trackingNumber)).limit(2);
      // exact and unique only: a tracking number shared by two orders is never guessed
      orderId = hits.length === 1 ? hits[0].id : null;
    }
    const [order] = orderId ? await tx.select().from(orders).where(eq(orders.id, orderId)).for("update") : [];

    const resolution = resolveMapping(input, mapping?.rules ?? [], values);
    let lastAppliedAt: Date | null = null;
    if (order) {
      const [last] = await tx
        .select({ at: courierEvents.occurredAt })
        .from(courierEvents)
        .where(and(eq(courierEvents.orderId, order.id), eq(courierEvents.mappingResult, "applied")))
        .orderBy(desc(courierEvents.occurredAt))
        .limit(1);
      lastAppliedAt = last?.at ?? null;
    }
    const decision = order
      ? decide(resolution, order.status, TRANSITIONS, input.occurredAt, lastAppliedAt)
      : { result: resolution.result === "mapped" ? ("no_change" as const) : resolution.result, apply: null };

    const [ev] = await tx
      .insert(courierEvents)
      .values({
        provider: input.provider,
        source: input.source,
        orderId: order?.id ?? null,
        externalParcelId: input.externalParcelId,
        trackingNumber: input.trackingNumber,
        externalEventId: input.externalEventId ?? null,
        stateId: input.stateId,
        stateName: input.stateName,
        stateLabel: input.stateLabel,
        previousStateName: input.previousStateName ?? null,
        situationSlug: input.situationSlug ?? null,
        situationLabel: input.situationLabel ?? null,
        isReturn: input.isReturn ?? null,
        parcelType: input.parcelType ?? null,
        occurredAt: input.occurredAt,
        raw: (input.raw ?? {}) as never,
        catalogVersionId: catalog.id,
        mappingVersionId: mapping?.version.id ?? null,
        mappedStatus: resolution.status,
        mappedReason: resolution.reason,
        mappingResult: decision.result,
        mappingDetail: order ? resolution.detail : `${resolution.detail ? resolution.detail + " · " : ""}Aucune commande liée à ce colis`,
      })
      .onConflictDoNothing()
      .returning({ id: courierEvents.id });
    if (!ev) return { duplicate: true };
    if (!order) return { duplicate: false, eventId: ev.id, orderNumber: null, result: decision.result };

    if (decision.apply) {
      await applyTransition(tx, order, decision.apply, {
        actorId: null,
        at: input.occurredAt,
        note: `ZR Express : ${input.stateLabel ?? input.stateName}${input.situationLabel ? ` — ${input.situationLabel}` : ""}`,
      });
      await audit(tx, SYSTEM_ACTOR, "order.status", { type: "order", id: order.number }, {
        before: { status: order.status },
        after: { status: decision.apply, source: `courier:${input.provider}`, courierState: input.stateName },
      });
    }

    // denormalised latest courier state (raw) — only from the newest event
    const patch: Partial<typeof orders.$inferInsert> = {};
    if (!order.courierUpdatedAt || input.occurredAt.getTime() >= order.courierUpdatedAt.getTime()) {
      Object.assign(patch, {
        courierProvider: input.provider,
        courierParcelId: input.externalParcelId ?? order.courierParcelId,
        courierStateName: input.stateName,
        courierStateLabel: input.stateLabel,
        courierSituationSlug: input.situationSlug ?? null,
        courierUpdatedAt: input.occurredAt,
      });
      if (resolution.reason) patch.issueReason = resolution.reason;
    }
    if (resolution.failedAttempt && decision.result !== "stale") patch.failedDeliveryAttempts = sql`${orders.failedDeliveryAttempts} + 1` as never;
    if (Object.keys(patch).length) await tx.update(orders).set(patch).where(eq(orders.id, order.id));
    return { duplicate: false, eventId: ev.id, orderNumber: order.number, result: decision.result };
  });
}
