import "server-only";
import type { z } from "zod";
import { env } from "../env";
import { AppError } from "../lib/errors";
import { log, redactText } from "../lib/logger";
import { appSecretProof, GRAPH_BASE, type GraphError } from "./graph";

/*
 * Meta Marketing API client (read-only).
 *  - token in the Authorization header (+ appsecret_proof), never in a logged URL;
 *  - cursor paging (paging.cursors.after) — never follows `paging.next`, which may embed a token;
 *  - reads the usage headers (X-Business-Use-Case-Usage, X-Ad-Account-Usage, X-App-Usage)
 *    and stops a sync early ("throttled") before Meta blocks the account;
 *  - retries transient errors with exponential backoff; zod-validates every response.
 */

export type ErrorCategory = "auth" | "permission" | "rate_limit" | "validation" | "network" | "upstream" | "unknown";

export class MetaApiError extends AppError {
  constructor(
    message: string,
    readonly category: ErrorCategory,
    readonly graph: GraphError | null,
    readonly httpStatus: number,
  ) {
    super("UPSTREAM_ERROR", message, { category, status: httpStatus, fbtrace: graph?.fbtrace_id });
  }
}

export function categorize(status: number, e: GraphError | null): ErrorCategory {
  const code = e?.code;
  if (code === 190 || code === 102 || status === 401) return "auth";
  if (code === 10 || code === 200 || code === 294 || (code !== undefined && code >= 200 && code < 300) || status === 403) return "permission";
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80000 || code === 80004 || (code !== undefined && code >= 80000 && code <= 80014) || status === 429) return "rate_limit";
  if (code === 100) return "validation";
  if (status >= 500 || code === 1 || code === 2) return "upstream";
  return "unknown";
}

export interface Usage {
  /** Highest utilisation percentage seen across the usage headers (0–100). */
  maxPct: number;
  /** Seconds Meta says to wait before full access is regained. */
  regainSec: number;
}

/** PURE: parses Meta's usage headers. */
export function parseUsage(h: Headers): Usage {
  let maxPct = 0;
  let regainSec = 0;
  const json = (name: string) => {
    const v = h.get(name);
    if (!v) return null;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return null;
    }
  };
  const buc = json("x-business-use-case-usage") as Record<string, { call_count?: number; total_cputime?: number; total_time?: number; estimated_time_to_regain_access?: number }[]> | null;
  for (const entries of Object.values(buc ?? {})) {
    for (const e of entries ?? []) {
      maxPct = Math.max(maxPct, e.call_count ?? 0, e.total_cputime ?? 0, e.total_time ?? 0);
      regainSec = Math.max(regainSec, (e.estimated_time_to_regain_access ?? 0) * 60);
    }
  }
  const acc = json("x-ad-account-usage") as { acc_id_util_pct?: number; reset_time_duration?: number } | null;
  if (acc) {
    maxPct = Math.max(maxPct, acc.acc_id_util_pct ?? 0);
    if ((acc.acc_id_util_pct ?? 0) >= 100) regainSec = Math.max(regainSec, acc.reset_time_duration ?? 0);
  }
  const app = json("x-app-usage") as { call_count?: number; total_cputime?: number; total_time?: number } | null;
  if (app) maxPct = Math.max(maxPct, app.call_count ?? 0, app.total_cputime ?? 0, app.total_time ?? 0);
  return { maxPct, regainSec };
}

export interface MetaClientOptions {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  maxRetries?: number;
  timeoutMs?: number;
  /** Stop (throttle) once utilisation reaches this percentage. */
  throttlePct?: number;
}

export class MetaClient {
  calls = 0;
  usage: Usage = { maxPct: 0, regainSec: 0 };
  private readonly f: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    private readonly token: string,
    private readonly opts: MetaClientOptions = {},
  ) {
    this.f = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  get throttled() {
    return this.usage.maxPct >= (this.opts.throttlePct ?? 90);
  }

  private url(path: string, params: Record<string, string | number | undefined>) {
    const e = env();
    const url = new URL(`${GRAPH_BASE}/${e.META_GRAPH_VERSION}/${path.replace(/^\/+/, "")}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined) url.searchParams.set(k, String(v));
    if (e.META_APP_SECRET) url.searchParams.set("appsecret_proof", appSecretProof(this.token, e.META_APP_SECRET));
    return url.toString();
  }

  async request<S extends z.ZodType>(method: "GET" | "POST", path: string, params: Record<string, string | number | undefined>, schema: S): Promise<z.infer<S>> {
    const max = this.opts.maxRetries ?? 3;
    for (let attempt = 0; ; attempt++) {
      if (this.throttled) throw new MetaApiError("Meta API usage limit reached — sync paused", "rate_limit", null, 429);
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 30_000);
      let status = 0;
      let graph: GraphError | null = null;
      try {
        this.calls++;
        const res = await this.f(this.url(path, params), {
          method,
          headers: { accept: "application/json", authorization: `Bearer ${this.token}` },
          signal: ctrl.signal,
        });
        status = res.status;
        const u = parseUsage(res.headers);
        this.usage = { maxPct: Math.max(this.usage.maxPct, u.maxPct), regainSec: Math.max(this.usage.regainSec, u.regainSec) };
        const text = await res.text();
        let body: unknown = null;
        try {
          body = text ? JSON.parse(text) : null;
        } catch {
          body = null;
        }
        graph = (body as { error?: GraphError } | null)?.error ?? null;
        if (res.ok && !graph) {
          const parsed = schema.safeParse(body);
          if (!parsed.success) {
            log.warn("meta_response_invalid", { path, issues: parsed.error.issues.slice(0, 5) });
            throw new MetaApiError(`Unexpected Meta response shape for ${path}`, "validation", null, status);
          }
          return parsed.data;
        }
      } catch (err) {
        if (err instanceof MetaApiError) throw err;
        if (attempt < max) {
          await this.sleep(this.backoff(attempt));
          continue;
        }
        throw new MetaApiError(`Meta API unreachable (${(err as Error).name})`, "network", null, 0);
      } finally {
        clearTimeout(timer);
      }
      const category = categorize(status, graph);
      const message = redactText(graph?.message ?? `HTTP ${status}`).slice(0, 300);
      const retryable = category === "upstream" || (category === "rate_limit" && !this.throttled);
      if (retryable && attempt < max) {
        await this.sleep(category === "rate_limit" ? Math.min(60_000, Math.max(this.backoff(attempt), this.usage.regainSec * 1000)) : this.backoff(attempt));
        continue;
      }
      throw new MetaApiError(`${message}${graph?.code !== undefined ? ` (code ${graph.code})` : ""}`, category, graph, status);
    }
  }

  private backoff(attempt: number) {
    return Math.min(30_000, 1000 * 2 ** attempt) + Math.floor(Math.random() * 300);
  }

  get<S extends z.ZodType>(path: string, params: Record<string, string | number | undefined>, schema: S) {
    return this.request("GET", path, params, schema);
  }

  post<S extends z.ZodType>(path: string, params: Record<string, string | number | undefined>, schema: S) {
    return this.request("POST", path, params, schema);
  }

  /** Follows cursor paging; stops at maxPages (safety) or when throttled (caller records "partial"). */
  async *paged<T>(path: string, params: Record<string, string | number | undefined>, schema: z.ZodType<{ data: T[]; paging?: { cursors?: { after?: string }; next?: string } | null }>, maxPages = 200) {
    let after: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      const r = await this.get(path, { ...params, after }, schema);
      yield r.data;
      after = r.paging?.cursors?.after;
      if (!r.paging?.next || !after) return;
    }
  }
}
