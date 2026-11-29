import "server-only";
import { gunzipSync, gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import type { DbOrTx } from "../db/client";
import { reportSnapshots } from "../db/schema-intel";
import { AppError } from "../lib/errors";
import { canonicalJson, sha256Hex } from "../lib/canonical";

/*
 * Frozen report inputs (§G). A snapshot stores the canonical, fully
 * denormalised dataset (gzip), its sha256 (inputs_hash), the engine version,
 * the config and the hash of the outputs computed from it. Rows are written
 * once and never updated or deleted by the application: regenerating a report
 * creates a NEW snapshot, so later orders, costs, rates or Meta data can never
 * change a report that was already produced.
 */

export interface FreezeInput<D> {
  kind: "profit" | "intelligence" | "combined";
  periodFrom: string;
  periodTo: string;
  timezone: string;
  engineVersion: string;
  config: unknown;
  dataset: D;
  outputs: unknown;
  generatedAt: Date;
  generatedBy: string | null;
  previousSnapshotId?: string | null;
}

export const hashOf = (v: unknown) => sha256Hex(canonicalJson(v));

export async function freezeSnapshot<D>(d: DbOrTx, input: FreezeInput<D>) {
  const canonical = canonicalJson(input.dataset);
  const [row] = await d
    .insert(reportSnapshots)
    .values({
      kind: input.kind,
      periodFrom: input.periodFrom,
      periodTo: input.periodTo,
      timezone: input.timezone,
      engineVersion: input.engineVersion,
      config: input.config as never,
      datasetGz: gzipSync(Buffer.from(canonical, "utf8"), { level: 9 }),
      inputsHash: sha256Hex(canonical),
      outputsHash: hashOf(input.outputs),
      previousSnapshotId: input.previousSnapshotId ?? null,
      generatedAt: input.generatedAt,
      generatedBy: input.generatedBy,
    })
    .returning({ id: reportSnapshots.id, inputsHash: reportSnapshots.inputsHash, outputsHash: reportSnapshots.outputsHash });
  return row;
}

/** Loads a frozen dataset and checks it still matches its recorded hash. */
export async function loadSnapshot<D>(d: DbOrTx, id: string) {
  const [s] = await d.select().from(reportSnapshots).where(eq(reportSnapshots.id, id));
  if (!s) throw new AppError("NOT_FOUND", "Snapshot not found");
  const canonical = gunzipSync(s.datasetGz).toString("utf8");
  if (sha256Hex(canonical) !== s.inputsHash) throw new AppError("CONFLICT", "Snapshot integrity check failed");
  return { snapshot: s, dataset: JSON.parse(canonical) as D };
}
