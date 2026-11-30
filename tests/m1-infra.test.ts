import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { Client, freshDb } from "./helpers";
import * as cron from "@/app/api/v1/internal/cron/[job]/route";
import { open, seal } from "@/server/lib/secrets";
import { redact, redactText } from "@/server/lib/logger";
import { acquireLease, releaseLease, runJob } from "@/server/jobs/runner";
import { resetEnvCache } from "@/server/env";
import * as labels from "@/admin/lib/labels-fr";
import { PERMISSION_LABEL } from "@/admin/lib/meta";
import { PERMISSIONS, can } from "@/server/auth/rbac";
import {
  COURIER_CHARGE_TYPES,
  COST_TYPE_VALUES,
  EVIDENCE_TYPE_VALUES,
  ISSUE_REASON_VALUES,
  MAPPING_RESULT_VALUES,
  ORDER_STATUS_VALUES,
  SETTLEMENT_STATUS_VALUES,
  VERIFICATION_STATUS_VALUES,
} from "@/lib/domain";
import type { Db } from "@/server/db/client";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => ({ db, close } = await freshDb()));
afterAll(() => close());
afterEach(() => {
  delete process.env.SECRETS_ENC_KEY;
  delete process.env.SECRETS_ENC_KEY_PREVIOUS;
  delete process.env.CRON_SECRET;
  resetEnvCache();
});

describe("secrets at rest", () => {
  it("AES-256-GCM round trip; tampering is detected; rotation keeps old ciphertexts readable", () => {
    const k1 = randomBytes(32).toString("base64");
    process.env.SECRETS_ENC_KEY = k1;
    resetEnvCache();
    const s = seal("token-123456789");
    expect(s.ciphertext).not.toContain("token");
    expect(open(s)).toBe("token-123456789");
    expect(() => open({ ...s, tag: Buffer.alloc(16).toString("base64") })).toThrow();

    process.env.SECRETS_ENC_KEY = randomBytes(32).toString("base64");
    process.env.SECRETS_ENC_KEY_PREVIOUS = k1;
    resetEnvCache();
    expect(open(s)).toBe("token-123456789");
    delete process.env.SECRETS_ENC_KEY_PREVIOUS;
    resetEnvCache();
    expect(() => open(s)).toThrow();
  });

  it("rejects a malformed key", () => {
    process.env.SECRETS_ENC_KEY = "short";
    resetEnvCache();
    expect(() => seal("x")).toThrow(/32 bytes/);
  });
});

describe("log redaction", () => {
  it("masks secret-looking keys and secrets embedded in text", () => {
    const out = redact({ apiKey: "abc", nested: { accessToken: "t", ok: 1 }, url: "https://graph.facebook.com/v24.0/me?access_token=EAAB123&fields=id", headers: { "X-Api-Key": "k", Authorization: "Bearer abcdefghijkl" } }) as { apiKey: string; nested: unknown; url: string; headers: Record<string, string> };
    expect(out.apiKey).toBe("[REDACTED]");
    expect(out.nested).toEqual({ accessToken: "[REDACTED]", ok: 1 });
    expect(out.url).toContain("access_token=[REDACTED]");
    expect(out.url).not.toContain("EAAB123");
    expect(out.headers["X-Api-Key"]).toBe("[REDACTED]");
    expect(redactText("Authorization: Bearer abcdefghijklmnop")).not.toContain("abcdefghijklmnop");
  });
});

describe("scheduled jobs", () => {
  it("a lease is exclusive until released or expired", async () => {
    const h = await acquireLease("test-job", 60);
    expect(h).toBeTruthy();
    expect(await acquireLease("test-job", 60)).toBeNull();
    await releaseLease("test-job", h!);
    const h2 = await acquireLease("test-job", 60);
    expect(h2).toBeTruthy();
    await db.execute(sql`update job_leases set expires_at = now() - interval '1 second' where name = 'test-job'`);
    expect(await acquireLease("test-job", 60)).toBeTruthy();
  });

  it("runJob records runs and skips overlapping ones", async () => {
    const r = await runJob("unit-job", "manual", async () => ({ n: 1 }));
    expect(r).toMatchObject({ status: "succeeded", n: 1 });
    await acquireLease("unit-job-2", 60, "someone-else");
    expect(await runJob("unit-job-2", "manual", async () => ({ n: 2 }))).toMatchObject({ status: "skipped" });
  });

  it("cron endpoint: disabled without CRON_SECRET, refuses a wrong secret, runs known jobs", async () => {
    const c = new Client(null);
    const call = (job: string, auth?: string) => c.call(cron.POST, "POST", `/api/v1/internal/cron/${job}`, { params: { job }, headers: auth ? { authorization: auth } : {} });
    expect((await call("zr-catalog-sync", "Bearer x")).data.error.code).toBe("NOT_CONFIGURED");
    process.env.CRON_SECRET = "c".repeat(40);
    resetEnvCache();
    expect((await call("zr-catalog-sync")).status).toBe(401);
    expect((await call("zr-catalog-sync", `Bearer ${"d".repeat(40)}`)).status).toBe(401);
    expect((await call("nope", `Bearer ${"c".repeat(40)}`)).status).toBe(404);
    const ok = await call("zr-catalog-sync", `Bearer ${"c".repeat(40)}`);
    expect(ok.status).toBe(200);
    // ZR not configured: nothing fetched, nothing invented
    expect(ok.data.result).toMatchObject({ status: "skipped", reason: "zr_not_configured" });
  });
});

describe("French admin labels (exhaustive)", () => {
  const nonEmpty = (v: unknown) => typeof v === "string" && v.trim().length > 0;
  it("every internal id has a French label distinct from the id", () => {
    const check = (ids: readonly string[], map: Record<string, unknown>) => {
      const pick = (v: unknown) => (typeof v === "string" ? v : String((v as { label?: string }).label ?? ""));
      for (const id of ids) {
        expect(map[id], id).toBeDefined();
        const text = pick(map[id]);
        expect(nonEmpty(text), id).toBe(true);
        expect(text, id).not.toBe(id);
      }
    };
    check(ORDER_STATUS_VALUES, labels.ORDER_STATUS);
    check(ORDER_STATUS_VALUES, labels.TRANSITION_VERB);
    check(ISSUE_REASON_VALUES, labels.ISSUE_REASON);
    check(SETTLEMENT_STATUS_VALUES, labels.SETTLEMENT_STATUS);
    check(MAPPING_RESULT_VALUES, labels.MAPPING_RESULT);
    check(VERIFICATION_STATUS_VALUES, labels.VERIFICATION_STATUS);
    check(EVIDENCE_TYPE_VALUES, labels.EVIDENCE_TYPE);
    check(COURIER_CHARGE_TYPES, labels.COURIER_CHARGE_TYPE);
    check(COST_TYPE_VALUES, labels.COST_TYPE);
    check(PERMISSIONS, PERMISSION_LABEL);
  });

  it("new permissions are admin-only by default", () => {
    for (const p of ["marketing:read", "marketing:write", "finance:read", "finance:write", "integrations:manage", "automation:manage"] as const) {
      expect(can("admin", p)).toBe(true);
      expect(can("staff", p)).toBe(false);
    }
  });
});

describe("nothing is seeded or assumed", () => {
  it("no courier catalogue, fee, rate or automation switch exists after a fresh install", async () => {
    const count = async (t: string) => Number(((await db.execute(sql.raw(`select count(*)::int n from ${t}`))) as unknown as { rows: { n: number }[] }).rows[0].n);
    for (const t of ["courier_catalog_versions", "courier_status_mappings", "courier_fee_schedule", "fx_rates", "meta_ad_accounts", "integration_secrets", "automation_rules"]) {
      expect(await count(t), t).toBe(0);
    }
  });
});
