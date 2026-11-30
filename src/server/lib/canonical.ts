import { createHash } from "node:crypto";

/**
 * Canonical JSON: object keys sorted, `undefined` dropped, arrays kept in
 * order. The same value always serialises to the same string, so its sha256
 * identifies the data (catalogue versions, report inputs/outputs).
 * Non-finite numbers are refused (they would not survive JSON).
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    if (typeof value === "number" && !Number.isFinite(value)) throw new Error("canonicalJson: non-finite number");
    return JSON.stringify(value) ?? "null";
  }
  if (value instanceof Date) return JSON.stringify(value.toISOString());
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? "null" : canonicalJson(v))).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
    .join(",")}}`;
}

export const sha256Hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
