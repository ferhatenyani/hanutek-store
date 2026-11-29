/*
 * PURE, deterministic statistics for the intelligence engine. No randomness,
 * no external service; closed-form approximations with known accuracy.
 */

/** Two-sided z for common confidence levels. */
export const Z: Record<number, number> = { 0.8: 1.2816, 0.9: 1.6449, 0.95: 1.96, 0.99: 2.5758 };

/** Standard normal CDF (Abramowitz & Stegun 26.2.17, |error| < 7.5e-8). */
export function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989422804014327 * Math.exp((-x * x) / 2);
  const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

export interface Interval {
  estimate: number | null;
  low: number | null;
  high: number | null;
}

/** Wilson score interval for a proportion k/n (well-behaved for small n and extreme rates). */
export function wilson(k: number, n: number, z = Z[0.95]): Interval {
  if (n <= 0) return { estimate: null, low: null, high: null };
  const p = k / n;
  const z2 = z * z;
  const den = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / den;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / den;
  return { estimate: p, low: Math.max(0, centre - half), high: Math.min(1, centre + half) };
}

/**
 * Garwood (exact-style) interval for a Poisson count, via the Wilson–Hilferty
 * approximation of the chi-square quantiles (accurate to a few % even for k ≈ 1).
 */
export function poisson(k: number, z = Z[0.95]): { low: number; high: number } {
  const low = k === 0 ? 0 : k * Math.pow(1 - 1 / (9 * k) - z / (3 * Math.sqrt(k)), 3);
  const k1 = k + 1;
  const high = k1 * Math.pow(1 - 1 / (9 * k1) + z / (3 * Math.sqrt(k1)), 3);
  return { low: Math.max(0, low), high };
}

/** CPA interval from spend and a conversion count: spend / [high, low] of the Poisson interval. */
export function cpaInterval(spend: number, conversions: number, z = Z[0.95]): Interval {
  if (spend <= 0) return { estimate: conversions > 0 ? 0 : null, low: conversions > 0 ? 0 : null, high: conversions > 0 ? 0 : null };
  const p = poisson(conversions, z);
  return { estimate: conversions > 0 ? spend / conversions : null, low: spend / p.high, high: p.low > 0 ? spend / p.low : null };
}

/** Two-proportion z-test (pooled). Returns z and the two-sided p-value. */
export function twoProportion(k1: number, n1: number, k2: number, n2: number): { z: number | null; p: number | null; diff: number | null } {
  if (n1 <= 0 || n2 <= 0) return { z: null, p: null, diff: null };
  const p1 = k1 / n1;
  const p2 = k2 / n2;
  const pool = (k1 + k2) / (n1 + n2);
  const se = Math.sqrt(pool * (1 - pool) * (1 / n1 + 1 / n2));
  if (se === 0) return { z: null, p: null, diff: p1 - p2 };
  const z = (p1 - p2) / se;
  return { z, p: 2 * (1 - normalCdf(Math.abs(z))), diff: p1 - p2 };
}

export function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Median absolute deviation (scaled ×1.4826 to estimate σ for normal data). */
export function mad(xs: number[]): number | null {
  const m = median(xs);
  if (m === null) return null;
  const dev = median(xs.map((x) => Math.abs(x - m)));
  return dev === null ? null : dev * 1.4826;
}

/**
 * Robust z-score of x against a history (median / MAD). When more than half of
 * the history is identical (MAD = 0 — typical of steady daily budgets), the
 * mean absolute deviation around the median (×1.2533 ≈ σ for normal data) is
 * used instead; null only when the history has no spread at all.
 */
export function robustZ(history: number[], x: number): number | null {
  if (history.length < 7) return null;
  const m = median(history)!;
  let s = mad(history)!;
  if (s === 0) s = (history.reduce((acc, v) => acc + Math.abs(v - m), 0) / history.length) * 1.2533;
  if (s === 0) return x === m ? 0 : null;
  return (x - m) / s;
}

/** Theil–Sen slope (median of pairwise slopes) over equally spaced points; robust to outliers. */
export function theilSen(ys: (number | null)[]): number | null {
  const pts = ys.map((y, i) => [i, y] as const).filter((p): p is readonly [number, number] => p[1] !== null && Number.isFinite(p[1]));
  if (pts.length < 4) return null;
  const slopes: number[] = [];
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) slopes.push((pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0]));
  return median(slopes);
}

/** Exponentially weighted moving average (last value), alpha in (0, 1]. */
export function ewma(xs: number[], alpha = 0.3): number | null {
  if (xs.length === 0) return null;
  let v = xs[0];
  for (let i = 1; i < xs.length; i++) v = alpha * xs[i] + (1 - alpha) * v;
  return v;
}

/** Relative change (b vs a); null when a is 0 or missing. */
export const relChange = (current: number | null, previous: number | null) => (current === null || previous === null || previous === 0 ? null : (current - previous) / Math.abs(previous));

export const round = (x: number | null, digits = 4) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 10 ** digits) / 10 ** digits);
