import "server-only";
import { createHmac } from "node:crypto";
import { env } from "../env";
import { redactText } from "../lib/logger";

/*
 * Minimal Meta Graph API transport (extended for the Marketing API in M3).
 *  - token in the Authorization header, never in a logged URL;
 *  - appsecret_proof when META_APP_SECRET is configured;
 *  - timeout; returns the parsed body + Meta's error object, never throws on HTTP errors.
 */

export const GRAPH_BASE = "https://graph.facebook.com";

export interface GraphError {
  message: string;
  type?: string;
  code?: number;
  error_subcode?: number;
  fbtrace_id?: string;
}

export interface GraphResult<T = unknown> {
  ok: boolean;
  status: number;
  body: T | null;
  error: GraphError | null;
  /** network / timeout failure (no HTTP response) */
  network: boolean;
}

export const appSecretProof = (token: string, secret: string) => createHmac("sha256", secret).update(token).digest("hex");

export async function graphPost<T = unknown>(path: string, payload: unknown, opts: { token: string; fetch?: typeof fetch; timeoutMs?: number }): Promise<GraphResult<T>> {
  const e = env();
  const url = new URL(`${GRAPH_BASE}/${e.META_GRAPH_VERSION}/${path.replace(/^\/+/, "")}`);
  if (e.META_APP_SECRET) url.searchParams.set("appsecret_proof", appSecretProof(opts.token, e.META_APP_SECRET));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 20_000);
  try {
    const res = await (opts.fetch ?? fetch)(url.toString(), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${opts.token}` },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    const err = (body as { error?: GraphError } | null)?.error ?? null;
    return {
      ok: res.ok && !err,
      status: res.status,
      body: body as T,
      error: err ? { ...err, message: redactText(String(err.message ?? "")).slice(0, 500) } : res.ok ? null : { message: `HTTP ${res.status}` },
      network: false,
    };
  } catch (err) {
    return { ok: false, status: 0, body: null, error: { message: `network: ${(err as Error).name}` }, network: true };
  } finally {
    clearTimeout(timer);
  }
}

/** Errors worth retrying later (throttling, transient, temporary unavailability, token issues an admin can fix). */
export function isRetryable(r: GraphResult): boolean {
  if (r.network || r.status === 0 || r.status === 429 || r.status >= 500) return true;
  const code = r.error?.code;
  return code !== undefined && [1, 2, 4, 17, 32, 102, 190, 341, 368, 613, 80004].includes(code);
}
