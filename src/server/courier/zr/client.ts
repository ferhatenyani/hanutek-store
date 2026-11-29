import "server-only";
import type { z } from "zod";
import { AppError } from "../../lib/errors";
import { log, redactText } from "../../lib/logger";
import {
  zrParcel,
  zrParcelPage,
  zrStateHistory,
  zrSupplierPaymentPage,
  zrWorkflowPage,
} from "./schemas";

/*
 * Read-only ZR Express API client. Auth = `X-Tenant` + `X-Api-Key` headers
 * (spec: every path takes X-Tenant; the key header is what the reference
 * integration used). Never creates, edits or deletes anything at ZR.
 *
 * Retries 429 / 5xx / network errors with exponential backoff + jitter,
 * honours Retry-After, enforces a timeout, validates every response with zod
 * and never logs credentials.
 */

export interface ZrCredentials {
  tenantId: string;
  apiKey: string;
  baseUrl: string;
}

export interface ZrClientOptions {
  fetch?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
  /** Test seam: replaces setTimeout-based waiting. */
  sleep?: (ms: number) => Promise<void>;
}

export class ZrClient {
  private readonly f: typeof fetch;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly sleep: (ms: number) => Promise<void>;
  /** Count of HTTP requests made (for sync_runs). */
  calls = 0;

  constructor(
    private readonly creds: ZrCredentials,
    opts: ZrClientOptions = {},
  ) {
    this.f = opts.fetch ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 20_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  private async request<S extends z.ZodType>(method: "GET" | "POST", path: string, schema: S, body?: unknown): Promise<z.infer<S>> {
    const url = `${this.creds.baseUrl.replace(/\/+$/, "")}${path}`;
    let lastError: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
      try {
        this.calls++;
        const res = await this.f(url, {
          method,
          headers: { accept: "application/json", "content-type": "application/json", "X-Tenant": this.creds.tenantId, "X-Api-Key": this.creds.apiKey },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: ctrl.signal,
        });
        const text = await res.text();
        if (res.status === 429 || res.status >= 500) {
          lastError = new AppError("UPSTREAM_ERROR", `ZR Express HTTP ${res.status}`, { status: res.status });
          if (attempt < this.maxRetries) {
            const retryAfter = Number(res.headers.get("retry-after"));
            await this.sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 60) * 1000 : this.backoff(attempt));
            continue;
          }
          throw lastError;
        }
        if (res.status === 401 || res.status === 403) {
          throw new AppError("UPSTREAM_ERROR", `ZR Express refused the credentials (HTTP ${res.status})`, { status: res.status, category: "auth" });
        }
        if (!res.ok) {
          throw new AppError("UPSTREAM_ERROR", `ZR Express HTTP ${res.status}: ${redactText(text.slice(0, 200))}`, { status: res.status, category: "upstream" });
        }
        let json: unknown;
        try {
          json = text ? JSON.parse(text) : null;
        } catch {
          throw new AppError("UPSTREAM_ERROR", "ZR Express returned non-JSON", { category: "validation" });
        }
        const parsed = schema.safeParse(json);
        if (!parsed.success) {
          log.warn("zr_response_invalid", { path, issues: parsed.error.issues.slice(0, 5) });
          throw new AppError("UPSTREAM_ERROR", `Unexpected ZR Express response shape for ${path}`, { category: "validation", raw: json });
        }
        return parsed.data;
      } catch (err) {
        if (err instanceof AppError) throw err;
        lastError = err; // network error / timeout
        if (attempt < this.maxRetries) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw new AppError("UPSTREAM_ERROR", `ZR Express unreachable: ${(err as Error).name}`, { category: "network" });
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError;
  }

  private backoff(attempt: number) {
    return Math.min(30_000, 500 * 2 ** attempt) + Math.floor(Math.random() * 250);
  }

  /** POST /workflows/search (paged). Returns every workflow with its states / transitions / situations. */
  async searchWorkflows(pageSize = 100) {
    const out: z.infer<typeof zrWorkflowPage>["items"] & object = [];
    for (let page = 1; page <= 50; page++) {
      const r = await this.request("POST", "/workflows/search", zrWorkflowPage, { pageSize, pageNumber: page });
      out.push(...(r.items ?? []));
      if (!r.hasNext) break;
    }
    return out;
  }

  /** GET /parcels/{trackingNumber}. */
  getParcelByTracking(trackingNumber: string) {
    return this.request("GET", `/parcels/${encodeURIComponent(trackingNumber)}`, zrParcel);
  }

  /** POST /parcels/search — one page (the M3 poller pages through open orders). */
  searchParcels(body: { pageSize: number; pageNumber: number; keyword?: string }) {
    return this.request("POST", "/parcels/search", zrParcelPage, body);
  }

  /** GET /parcels/{parcelId}/state-history. */
  getStateHistory(parcelId: string) {
    return this.request("GET", `/parcels/${encodeURIComponent(parcelId)}/state-history`, zrStateHistory);
  }

  /** POST /supplier-payment/search — one page. Stored RAW; field meanings unverified. */
  searchSupplierPayments(body: { pageSize: number; pageNumber: number }) {
    return this.request("POST", "/supplier-payment/search", zrSupplierPaymentPage, body);
  }
}
