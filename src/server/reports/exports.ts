import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb } from "../db/client";
import { reportArtifacts } from "../db/schema-intel";
import { sha256Hex } from "../lib/canonical";
import { runOutputs } from "../intelligence/runs";
import { renderMarkdown, renderXlsx } from "./intelligence-report";

/*
 * Report artifacts are rendered ONCE from the frozen run and stored
 * (report_artifacts, unique per snapshot and format); later downloads serve
 * the stored bytes unchanged. Rendering is deterministic, so a re-render
 * would produce the same bytes anyway (tested).
 */

export type ExportFormat = "md" | "xlsx";
export const CONTENT_TYPE: Record<ExportFormat, string> = {
  md: "text/markdown; charset=utf-8",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

export async function exportRun(runId: string, format: ExportFormat) {
  const out = await runOutputs(runId);
  const db = await getDb();
  const snapshotId = out.snapshot.id;
  const [existing] = await db.select().from(reportArtifacts).where(and(eq(reportArtifacts.snapshotId, snapshotId), eq(reportArtifacts.format, format)));
  if (existing) return { fileName: existing.fileName, bytes: Buffer.from(existing.bytes), sha256: existing.sha256, contentType: CONTENT_TYPE[format], stored: true };
  const input = {
    runId,
    generatedAt: out.snapshot.generatedAt.toISOString(),
    inputsHash: out.snapshot.inputsHash,
    outputsHash: out.snapshot.outputsHash ?? "",
    snapshotId,
    dataset: out.dataset,
    result: out.result,
    automation: out.automation,
  };
  const bytes = format === "md" ? Buffer.from(renderMarkdown(input), "utf8") : renderXlsx(input);
  const fileName = `rapport-intelligence_${out.run.periodFrom}_${out.run.periodTo}_${runId.slice(0, 8)}.${format}`;
  const sha256 = sha256Hex(bytes);
  await db.insert(reportArtifacts).values({ snapshotId, format, fileName, bytes, sha256 }).onConflictDoNothing();
  return { fileName, bytes, sha256, contentType: CONTENT_TYPE[format], stored: false };
}
