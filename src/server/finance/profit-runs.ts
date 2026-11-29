import "server-only";
import { desc, eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { profitRuns } from "../db/schema-finance";
import { AppError } from "../lib/errors";
import { audit, type AuditActor } from "../services/audit";
import { freezeSnapshot, hashOf, loadSnapshot } from "../reports/snapshots";
import { computeFinance } from "./engine/compute";
import { DEFAULT_FINANCE_CONFIG, FINANCE_ENGINE_VERSION, type FinanceConfig, type FinanceDataset } from "./engine/types";
import { loadFinanceDataset, REPORT_TZ } from "./loaders";

/*
 * Net profit is computed ONLY here, on an explicit request with a selected
 * period ("Calculer le bénéfice net"). The inputs are frozen in a report
 * snapshot first, so the stored result can always be re-derived (verify)
 * and never changes when new data arrives.
 */

export async function financeSummary(from: string, to: string) {
  const db = await getDb();
  const ds = await loadFinanceDataset(db, from, to);
  // live view: NEVER includes net profit
  return computeFinance(ds, { ...DEFAULT_FINANCE_CONFIG, includeNetProfit: false });
}

export async function createProfitRun(from: string, to: string, actor: AuditActor, now = new Date()) {
  const db = await getDb();
  const config: FinanceConfig = { ...DEFAULT_FINANCE_CONFIG, includeNetProfit: true };
  return db.transaction(async (tx) => {
    const dataset = await loadFinanceDataset(tx, from, to, now);
    const result = computeFinance(dataset, config);
    const snap = await freezeSnapshot(tx, {
      kind: "profit",
      periodFrom: from,
      periodTo: to,
      timezone: REPORT_TZ,
      engineVersion: FINANCE_ENGINE_VERSION,
      config,
      dataset,
      outputs: result,
      generatedAt: now,
      generatedBy: actor.id,
    });
    const [run] = await tx
      .insert(profitRuns)
      .values({
        periodFrom: from,
        periodTo: to,
        timezone: REPORT_TZ,
        engineVersion: FINANCE_ENGINE_VERSION,
        inputsHash: snap.inputsHash,
        snapshotId: snap.id,
        result: result as never,
        complete: result.complete,
        requestedBy: actor.id,
      })
      .returning();
    await audit(tx, actor, "finance.profit_run", { type: "profit_run", id: run.id }, { after: { from, to, inputsHash: snap.inputsHash, complete: result.complete, netProfit: result.netProfit?.amount ?? null } });
    return { run: { id: run.id, createdAt: run.createdAt.toISOString(), inputsHash: snap.inputsHash, outputsHash: snap.outputsHash, snapshotId: snap.id }, result };
  });
}

export async function listProfitRuns(limit = 100) {
  const db = await getDb();
  const rows = await db
    .select({ id: profitRuns.id, periodFrom: profitRuns.periodFrom, periodTo: profitRuns.periodTo, engineVersion: profitRuns.engineVersion, inputsHash: profitRuns.inputsHash, complete: profitRuns.complete, createdAt: profitRuns.createdAt, requestedBy: profitRuns.requestedBy, result: profitRuns.result })
    .from(profitRuns)
    .orderBy(desc(profitRuns.createdAt))
    .limit(limit);
  return rows.map(({ result, ...r }) => ({ ...r, netProfit: (result as { netProfit?: { amount: number } | null }).netProfit?.amount ?? null }));
}

export async function getProfitRun(id: string) {
  const db = await getDb();
  const [run] = await db.select().from(profitRuns).where(eq(profitRuns.id, id));
  if (!run) throw new AppError("NOT_FOUND", "Profit run not found");
  return run;
}

/**
 * Recomputes a stored run from its FROZEN dataset with the engine version that
 * produced it. Equal hashes prove the report is reproducible; a different
 * engine version is reported rather than silently re-rendered.
 */
export async function verifyProfitRun(id: string) {
  const db = await getDb();
  const run = await getProfitRun(id);
  if (!run.snapshotId) throw new AppError("CONFLICT", "No snapshot for this run");
  const { snapshot, dataset } = await loadSnapshot<FinanceDataset>(db, run.snapshotId);
  if (snapshot.engineVersion !== FINANCE_ENGINE_VERSION) {
    return { reproducible: null, reason: "engine_version_changed", storedEngineVersion: snapshot.engineVersion, currentEngineVersion: FINANCE_ENGINE_VERSION };
  }
  const result = computeFinance(dataset, snapshot.config as FinanceConfig);
  const outputsHash = hashOf(result);
  return { reproducible: outputsHash === snapshot.outputsHash && hashOf(run.result) === snapshot.outputsHash, inputsHash: snapshot.inputsHash, outputsHash, storedOutputsHash: snapshot.outputsHash };
}
