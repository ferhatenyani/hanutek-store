import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { orders } from "../db/schema";
import {
  courierCharges,
  courierFeeSchedule,
  courierFieldInterpretations,
  courierTransferLines,
  courierTransfers,
  expenses,
  settlementImports,
  transferAllocations,
} from "../db/schema-finance";
import { AppError } from "../lib/errors";
import { audit, type AuditActor } from "../services/audit";
import type { CourierChargeType, CourierProvider, EvidenceType, VerificationStatus } from "@/lib/domain";
import { computeCourierMoney } from "./courier-money";
import { refreshSettlementStatus } from "./settlement";

/*
 * Courier money records — evidence-based, append-only:
 *  - fee schedule: optional EXPECTED values entered by an admin (empty by default)
 *  - charges: ACTUAL fees / deductions with evidence (one live row per order × type)
 *  - transfers + allocations: cash received and its reconciliation with delivered orders
 *  - imports: raw files kept until a parser for the real ZR format exists
 *  - field interpretations: meaning of undocumented courier fields, with evidence
 */

interface Evidence {
  verificationStatus?: VerificationStatus;
  evidenceType?: EvidenceType | null;
  evidenceRef?: string | null;
}

function checkEvidence(e: Evidence) {
  if (e.verificationStatus === "verified" && (!e.evidenceType || !e.evidenceRef?.trim())) {
    throw new AppError("VALIDATION", "Evidence required", { fields: { evidenceRef: "evidence_required" } });
  }
}

async function orderByNumber(d: DbOrTx, number: string, lock = false) {
  const q = d.select().from(orders).where(eq(orders.number, number.toUpperCase()));
  const [o] = lock ? await q.for("update") : await q;
  if (!o) throw new AppError("NOT_FOUND", "Order not found");
  return o;
}

// ------------------------------------------------------------ fee schedule (expected values)

export interface FeeEntryInput extends Evidence {
  provider: CourierProvider;
  feeType: CourierChargeType;
  wilaya?: string | null;
  deliveryType?: "home" | "pickup-point" | null;
  amount?: number | null;
  rateBp?: number | null;
  validFrom: Date;
  note?: string | null;
}

export async function addFeeEntry(d: DbOrTx, input: FeeEntryInput, actor: AuditActor) {
  checkEvidence(input);
  if ((input.amount ?? null) === null && (input.rateBp ?? null) === null) throw new AppError("VALIDATION", "Amount or rate required", { fields: { amount: "required" } });
  const [row] = await d
    .insert(courierFeeSchedule)
    .values({
      provider: input.provider,
      feeType: input.feeType,
      wilaya: input.wilaya ?? null,
      deliveryType: input.deliveryType ?? null,
      amount: input.amount ?? null,
      rateBp: input.rateBp ?? null,
      validFrom: input.validFrom,
      note: input.note ?? null,
      verificationStatus: input.verificationStatus ?? "pending_verification",
      evidenceType: input.evidenceType ?? null,
      evidenceRef: input.evidenceRef ?? null,
      createdBy: actor.id,
    })
    .returning();
  await audit(d, actor, "courier_fee.create", { type: "courier_fee", id: row.id }, { after: row });
  return row;
}

// ------------------------------------------------------------ actual charges

export interface ChargeInput extends Evidence {
  provider: CourierProvider;
  orderNumber?: string | null;
  chargeType: CourierChargeType;
  amount: number;
  settlement: "deducted_from_transfer" | "invoiced" | "paid_directly";
  transferId?: string | null;
  chargeDate?: string | null;
  note?: string | null;
  source?: "manual" | "csv_import" | "api";
}

export async function recordCharge(d: DbOrTx, input: ChargeInput, actor: AuditActor) {
  checkEvidence(input);
  const order = input.orderNumber ? await orderByNumber(d, input.orderNumber, true) : null;
  if (input.transferId) {
    const [t] = await d.select({ id: courierTransfers.id }).from(courierTransfers).where(eq(courierTransfers.id, input.transferId));
    if (!t) throw new AppError("NOT_FOUND", "Transfer not found");
  }
  if (order) {
    // double-count guard (also enforced by courier_charges_live_uq)
    const [live] = await d
      .select({ id: courierCharges.id })
      .from(courierCharges)
      .where(and(eq(courierCharges.orderId, order.id), eq(courierCharges.chargeType, input.chargeType), isNull(courierCharges.voidedAt)));
    if (live) throw new AppError("CONFLICT", "A live charge of this type already exists for this order");
  }
  const [row] = await d
    .insert(courierCharges)
    .values({
      provider: input.provider,
      orderId: order?.id ?? null,
      chargeType: input.chargeType,
      amount: input.amount,
      settlement: input.settlement,
      transferId: input.transferId ?? null,
      chargeDate: input.chargeDate ?? null,
      note: input.note ?? null,
      verificationStatus: input.verificationStatus ?? "pending_verification",
      evidenceType: input.evidenceType ?? null,
      evidenceRef: input.evidenceRef ?? null,
      source: input.source ?? "manual",
      createdBy: actor.id,
    })
    .returning();
  if (order) await refreshSettlementStatus(d, order.id);
  await audit(d, actor, "courier_charge.create", { type: "order", id: order?.number ?? null }, { after: row });
  return row;
}

export async function voidCharge(d: DbOrTx, chargeId: string, reason: string, actor: AuditActor) {
  const [c] = await d.select().from(courierCharges).where(eq(courierCharges.id, chargeId)).for("update");
  if (!c) throw new AppError("NOT_FOUND", "Charge not found");
  if (c.voidedAt) throw new AppError("CONFLICT", "Already voided");
  const [row] = await d.update(courierCharges).set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: reason }).where(eq(courierCharges.id, chargeId)).returning();
  if (c.orderId) await refreshSettlementStatus(d, c.orderId);
  await audit(d, actor, "courier_charge.void", { type: "courier_charge", id: chargeId }, { before: c, after: { voidReason: reason } });
  return row;
}

// ------------------------------------------------------------ transfers & allocations

export interface TransferInput extends Evidence {
  provider: CourierProvider;
  transferDate: string;
  receivedAt?: Date | null;
  amount: number;
  method?: "cash" | "bank" | "other";
  kind?: "regular" | "advance" | "scheduled" | "unknown";
  externalRef?: string | null;
  externalId?: string | null;
  externalStatusRaw?: string | null;
  source?: "manual" | "csv_import" | "api";
  importId?: string | null;
  raw?: unknown;
  note?: string | null;
}

export async function recordTransfer(d: DbOrTx, input: TransferInput, actor: AuditActor) {
  checkEvidence(input);
  if (input.externalId) {
    const [dup] = await d
      .select({ id: courierTransfers.id })
      .from(courierTransfers)
      .where(and(eq(courierTransfers.provider, input.provider), eq(courierTransfers.externalId, input.externalId)));
    if (dup) throw new AppError("CONFLICT", "Transfer already recorded");
  }
  const [row] = await d
    .insert(courierTransfers)
    .values({
      provider: input.provider,
      transferDate: input.transferDate,
      receivedAt: input.receivedAt ?? null,
      amount: input.amount,
      method: input.method ?? "cash",
      kind: input.kind ?? "unknown",
      externalRef: input.externalRef ?? null,
      externalId: input.externalId ?? null,
      externalStatusRaw: input.externalStatusRaw ?? null,
      source: input.source ?? "manual",
      importId: input.importId ?? null,
      raw: (input.raw ?? null) as never,
      note: input.note ?? null,
      verificationStatus: input.verificationStatus ?? "pending_verification",
      evidenceType: input.evidenceType ?? null,
      evidenceRef: input.evidenceRef ?? null,
      createdBy: actor.id,
    })
    .returning();
  await audit(d, actor, "transfer.create", { type: "transfer", id: row.id }, { after: row });
  return row;
}

/** Raw per-parcel lines of a transfer, matched to orders by tracking number (exact). */
export async function addTransferLines(d: DbOrTx, transferId: string, lines: { trackingNumber: string | null; raw: unknown }[]) {
  const tracking = [...new Set(lines.map((l) => l.trackingNumber).filter((x): x is string => Boolean(x)))];
  const found = tracking.length ? await d.select({ id: orders.id, tn: orders.trackingNumber }).from(orders).where(inArray(orders.trackingNumber, tracking)) : [];
  const rows = lines.map((l) => {
    const hits = found.filter((f) => f.tn === l.trackingNumber);
    return {
      transferId,
      trackingNumber: l.trackingNumber,
      orderId: hits.length === 1 ? hits[0].id : null,
      matchStatus: hits.length === 1 ? "matched" : hits.length > 1 ? "ambiguous" : "unmatched",
      raw: (l.raw ?? {}) as never,
    };
  });
  if (rows.length) await d.insert(courierTransferLines).values(rows);
  return rows.map((r) => ({ trackingNumber: r.trackingNumber, matchStatus: r.matchStatus }));
}

export async function transferBalance(d: DbOrTx, transferId: string) {
  const [t] = await d.select().from(courierTransfers).where(eq(courierTransfers.id, transferId));
  if (!t) throw new AppError("NOT_FOUND", "Transfer not found");
  const [{ allocated }] = await d
    .select({ allocated: sql<number>`coalesce(sum(${transferAllocations.amount}), 0)::int` })
    .from(transferAllocations)
    .where(eq(transferAllocations.transferId, transferId));
  return { transfer: t, allocated: Number(allocated), unallocated: t.amount - Number(allocated) };
}

export async function allocate(d: DbOrTx, input: { transferId: string; orderNumber: string; amount: number; note?: string | null; allocatedBy?: "manual" | "line_match" }, actor: AuditActor) {
  // lock the transfer: concurrent allocations can never exceed its amount
  await d.select({ id: courierTransfers.id }).from(courierTransfers).where(eq(courierTransfers.id, input.transferId)).for("update");
  const bal = await transferBalance(d, input.transferId);
  const order = await orderByNumber(d, input.orderNumber, true);
  if (order.status !== "delivered") throw new AppError("CONFLICT", "Only delivered orders can receive a transfer allocation");
  if (input.amount <= 0) throw new AppError("VALIDATION", "Invalid amount", { fields: { amount: "invalid_amount" } });
  if (input.amount > bal.unallocated) throw new AppError("CONFLICT", "Allocation exceeds the unallocated amount of the transfer");
  const [row] = await d
    .insert(transferAllocations)
    .values({ transferId: input.transferId, orderId: order.id, amount: input.amount, allocatedBy: input.allocatedBy ?? "manual", note: input.note ?? null, createdBy: actor.id })
    .returning();
  const settlementStatus = await refreshSettlementStatus(d, order.id);
  await audit(d, actor, "transfer.allocate", { type: "order", id: order.number }, { after: { transferId: input.transferId, amount: input.amount, settlementStatus } });
  return { allocation: row, settlementStatus };
}

export async function reverseAllocation(d: DbOrTx, allocationId: string, note: string, actor: AuditActor) {
  const [a] = await d.select().from(transferAllocations).where(eq(transferAllocations.id, allocationId)).for("update");
  if (!a) throw new AppError("NOT_FOUND", "Allocation not found");
  if (a.reversesId || a.amount <= 0) throw new AppError("CONFLICT", "Allocation already reversed");
  const [done] = await d.select({ id: transferAllocations.id }).from(transferAllocations).where(eq(transferAllocations.reversesId, a.id));
  if (done) throw new AppError("CONFLICT", "Allocation already reversed");
  const [row] = await d
    .insert(transferAllocations)
    .values({ transferId: a.transferId, orderId: a.orderId, amount: -a.amount, allocatedBy: "manual", reversesId: a.id, note, createdBy: actor.id })
    .returning();
  const settlementStatus = await refreshSettlementStatus(d, a.orderId);
  await audit(d, actor, "transfer.allocation_reverse", { type: "transfer_allocation", id: a.id }, { after: { amount: -a.amount, note, settlementStatus } });
  return { allocation: row, settlementStatus };
}

/** Admin accepts the allocations of a delivered order as final despite a difference (audited). */
export async function closeSettlement(d: DbOrTx, orderNumber: string, note: string, actor: AuditActor) {
  const order = await orderByNumber(d, orderNumber, true);
  if (order.status !== "delivered") throw new AppError("CONFLICT", "Only delivered orders can receive a transfer allocation");
  if (order.settlementClosedAt) throw new AppError("CONFLICT", "Settlement already closed");
  await d.update(orders).set({ settlementClosedAt: new Date(), settlementClosedBy: actor.id }).where(eq(orders.id, order.id));
  const settlementStatus = await refreshSettlementStatus(d, order.id);
  await audit(d, actor, "settlement.close", { type: "order", id: order.number }, { before: { settlementStatus: order.settlementStatus }, after: { settlementStatus, note } });
  return { settlementStatus };
}

/** Full courier money breakdown of one order (French labels are applied by the admin UI). */
export async function orderCourierMoney(d: DbOrTx, orderNumber: string) {
  const order = await orderByNumber(d, orderNumber);
  const [charges, fees, [{ allocated }], allocations] = await Promise.all([
    d.select().from(courierCharges).where(eq(courierCharges.orderId, order.id)),
    d.select().from(courierFeeSchedule).where(eq(courierFeeSchedule.provider, "zr_express")),
    d.select({ allocated: sql<number>`coalesce(sum(${transferAllocations.amount}), 0)::int` }).from(transferAllocations).where(eq(transferAllocations.orderId, order.id)),
    d.select().from(transferAllocations).where(eq(transferAllocations.orderId, order.id)).orderBy(desc(transferAllocations.createdAt)),
  ]);
  const money = computeCourierMoney(
    { status: order.status, subtotal: order.subtotal, discount: order.discount, shippingFee: order.shippingFee, wilaya: order.shipWilaya, deliveredAt: order.deliveredAt, returnedAt: order.returnedAt, placedAt: order.placedAt },
    charges,
    fees,
    Number(allocated),
  );
  return { order: { number: order.number, status: order.status, settlementStatus: order.settlementStatus, settlementClosedAt: order.settlementClosedAt?.toISOString() ?? null }, money, charges, allocations };
}

/** Delivered orders still waiting for (part of) their transfer, oldest first, with their age in days. */
export async function awaitingTransfer(d: DbOrTx, limit = 200) {
  const rows = await d
    .select({ number: orders.number, deliveredAt: orders.deliveredAt, subtotal: orders.subtotal, discount: orders.discount, trackingNumber: orders.trackingNumber, wilaya: orders.shipWilaya, settlementStatus: orders.settlementStatus })
    .from(orders)
    .where(and(eq(orders.status, "delivered"), inArray(orders.settlementStatus, ["awaiting_transfer", "partially_settled"])))
    .orderBy(orders.deliveredAt)
    .limit(limit);
  const now = Date.now();
  return rows.map((r) => ({ ...r, productAmount: Math.max(0, r.subtotal - r.discount), ageDays: r.deliveredAt ? Math.floor((now - r.deliveredAt.getTime()) / 86_400_000) : null }));
}

// ------------------------------------------------------------ imports (raw until a real parser exists)

/** Minimal RFC 4180 CSV reader (quoted fields, "" escapes, CRLF/LF, ; or , separators). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

/**
 * Stores an uploaded settlement file RAW. No parser is registered until a real
 * ZR Express export sample is available, so the import stays "awaiting_parser"
 * and nothing is booked from it.
 */
export async function createSettlementImport(d: DbOrTx, input: { provider: CourierProvider; fileName: string; content: string }, actor: AuditActor) {
  const sha = createHash("sha256").update(input.content).digest("hex");
  const [dup] = await d.select({ id: settlementImports.id }).from(settlementImports).where(and(eq(settlementImports.provider, input.provider), eq(settlementImports.sha256, sha)));
  if (dup) throw new AppError("CONFLICT", "This file was already imported");
  const table = parseCsv(input.content);
  const [header = [], ...rows] = table;
  if (rows.length > 20_000) throw new AppError("PAYLOAD_TOO_LARGE", "Too many rows");
  const [row] = await d
    .insert(settlementImports)
    .values({ provider: input.provider, fileName: input.fileName, sha256: sha, status: "awaiting_parser", rowCount: rows.length, header, rows, createdBy: actor.id })
    .returning({ id: settlementImports.id, status: settlementImports.status, rowCount: settlementImports.rowCount, createdAt: settlementImports.createdAt });
  await audit(d, actor, "settlement_import.create", { type: "settlement_import", id: row.id }, { after: { fileName: input.fileName, rows: rows.length, header } });
  return { ...row, header };
}

// ------------------------------------------------------------ field interpretations

export async function interpretField(
  d: DbOrTx,
  input: { provider: CourierProvider; fieldPath: string; chargeType?: CourierChargeType | null; meaning: string; evidenceType: EvidenceType; evidenceRef: string },
  actor: AuditActor,
) {
  const [live] = await d
    .select({ id: courierFieldInterpretations.id })
    .from(courierFieldInterpretations)
    .where(and(eq(courierFieldInterpretations.provider, input.provider), eq(courierFieldInterpretations.fieldPath, input.fieldPath), isNull(courierFieldInterpretations.retiredAt)));
  if (live) throw new AppError("CONFLICT", "A live interpretation already exists for this field");
  const [row] = await d.insert(courierFieldInterpretations).values({ ...input, chargeType: input.chargeType ?? null, createdBy: actor.id }).returning();
  await audit(d, actor, "courier_field.interpret", { type: "courier_field", id: input.fieldPath }, { after: row });
  return row;
}

// ------------------------------------------------------------ other expenses

export async function addExpense(
  d: DbOrTx,
  input: { expenseDate: string; category: string; amount: number; note?: string | null; allocation?: "none" | "product" | "campaign"; productId?: string | null; metaCampaignId?: string | null },
  actor: AuditActor,
) {
  const allocation = input.allocation ?? "none";
  if (allocation === "product" && !input.productId) throw new AppError("VALIDATION", "Product required", { fields: { productId: "required" } });
  if (allocation === "campaign" && !input.metaCampaignId) throw new AppError("VALIDATION", "Campaign required", { fields: { metaCampaignId: "required" } });
  const [row] = await d
    .insert(expenses)
    .values({ ...input, allocation, productId: allocation === "product" ? input.productId : null, metaCampaignId: allocation === "campaign" ? input.metaCampaignId : null, createdBy: actor.id })
    .returning();
  await audit(d, actor, "expense.create", { type: "expense", id: row.id }, { after: row });
  return row;
}

export async function voidExpense(d: DbOrTx, id: string, reason: string, actor: AuditActor) {
  const [e] = await d.select().from(expenses).where(eq(expenses.id, id)).for("update");
  if (!e) throw new AppError("NOT_FOUND", "Expense not found");
  if (e.voidedAt) throw new AppError("CONFLICT", "Already voided");
  const [row] = await d.update(expenses).set({ voidedAt: new Date(), voidedBy: actor.id, voidReason: reason }).where(eq(expenses.id, id)).returning();
  await audit(d, actor, "expense.void", { type: "expense", id }, { after: { voidReason: reason } });
  return row;
}
