/** Minimal structured JSON logger (stdout) — ships cleanly to any log collector. */
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
type Level = keyof typeof LEVELS;

const threshold = (): number => LEVELS[(process.env.LOG_LEVEL as Level) ?? "info"] ?? LEVELS.info;

/** Field names whose values must never reach the logs. */
const SECRET_KEY = /(token|secret|password|passwd|api[-_]?key|authorization|appsecret_proof|cookie|x-tenant)/i;
/** Secrets embedded in strings (URLs, error messages from upstream APIs). */
const SECRET_IN_TEXT: [RegExp, string][] = [
  [/((?:access_token|appsecret_proof|api_key|apikey|client_secret)=)[^&\s"']+/gi, "$1[REDACTED]"],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1[REDACTED]"],
  [/("?x-api-key"?\s*[:=]\s*"?)[^"\s,}]+/gi, "$1[REDACTED]"],
];

export function redactText(s: string): string {
  let out = s;
  for (const [re, rep] of SECRET_IN_TEXT) out = out.replace(re, rep);
  return out;
}

/** Deep copy with secret-looking keys masked and secret patterns scrubbed from strings. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[…]";
  if (typeof value === "string") return redactText(value);
  if (value instanceof Error) return { name: value.name, message: redactText(value.message), stack: value.stack && redactText(value.stack) };
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = SECRET_KEY.test(k) && v !== null && v !== undefined && typeof v !== "boolean" ? "[REDACTED]" : redact(v, depth + 1);
    return out;
  }
  return value;
}

function write(level: Level, msg: string, fields?: Record<string, unknown>) {
  if (process.env.NODE_ENV === "test" && level !== "error") return;
  if (LEVELS[level] < threshold()) return;
  const line = JSON.stringify({ t: new Date().toISOString(), level, msg, ...(fields ? (redact(fields) as Record<string, unknown>) : {}) });
  (level === "error" ? console.error : console.log)(line);
}

export const log = {
  debug: (msg: string, f?: Record<string, unknown>) => write("debug", msg, f),
  info: (msg: string, f?: Record<string, unknown>) => write("info", msg, f),
  warn: (msg: string, f?: Record<string, unknown>) => write("warn", msg, f),
  error: (msg: string, f?: Record<string, unknown>) => write("error", msg, f),
};
