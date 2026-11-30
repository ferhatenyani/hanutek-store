import { z } from "zod";

/*
 * Marketing API response shapes (fields we request). Numbers arrive as
 * strings; we keep exact decimal strings for money. Unknown extra fields are
 * stripped from the parsed object but kept in `raw` columns.
 */

const s = z.string().nullable().optional();
const paging = z.object({ cursors: z.object({ before: z.string().optional(), after: z.string().optional() }).optional(), next: z.string().optional() }).nullable().optional();
export const page = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item), paging });

export const meSchema = z.object({ id: z.string(), name: s });
export const permissionsSchema = z.object({ data: z.array(z.object({ permission: z.string(), status: z.string() })) });

export const adAccountSchema = z.object({
  id: z.string(), // "act_…"
  account_id: s,
  name: s,
  currency: s,
  timezone_name: s,
  account_status: z.number().nullable().optional(),
});

export const campaignSchema = z.object({
  id: z.string(),
  name: s,
  status: s,
  effective_status: s,
  objective: s,
  buying_type: s,
  daily_budget: s,
  lifetime_budget: s,
  bid_strategy: s,
  created_time: s,
  updated_time: s,
});

export const adsetSchema = z.object({
  id: z.string(),
  name: s,
  campaign_id: z.string(),
  status: s,
  effective_status: s,
  optimization_goal: s,
  billing_event: s,
  daily_budget: s,
  lifetime_budget: s,
  targeting: z.unknown().optional(),
  created_time: s,
  updated_time: s,
});

export const adSchema = z.object({
  id: z.string(),
  name: s,
  adset_id: z.string(),
  campaign_id: z.string(),
  status: s,
  effective_status: s,
  creative: z.object({ id: z.string() }).nullable().optional(),
  created_time: s,
  updated_time: s,
});

export const creativeSchema = z.object({
  id: z.string(),
  name: s,
  title: s,
  body: s,
  image_hash: s,
  video_id: s,
  thumbnail_url: s,
  call_to_action_type: s,
  object_story_spec: z.unknown().optional(),
  status: s,
});

const actionItem = z.object({ action_type: z.string(), value: z.string().optional() }).catchall(z.unknown());

export const insightRowSchema = z
  .object({
    ad_id: z.string(),
    adset_id: z.string(),
    campaign_id: z.string(),
    date_start: z.string(),
    date_stop: z.string().optional(),
    spend: s,
    impressions: s,
    reach: s,
    frequency: s,
    clicks: s,
    inline_link_clicks: s,
    actions: z.array(actionItem).nullable().optional(),
    action_values: z.array(actionItem).nullable().optional(),
  })
  .catchall(z.unknown());

export const asyncJobSchema = z.object({ report_run_id: z.string() });
export const asyncStatusSchema = z.object({ id: z.string(), async_status: z.string(), async_percent_completion: z.number().optional() });

export type InsightRow = z.infer<typeof insightRowSchema>;
export type ActionItem = z.infer<typeof actionItem>;

// ------------------------------------------------------------ PURE helpers

/**
 * Meta budgets are integers in the currency's MINOR unit ("5000" = 50.00 USD);
 * spend / action values are decimals in the MAJOR unit. Returns a decimal string.
 */
export function minorToMajor(v: string | null | undefined, currency: string | null | undefined): string | null {
  if (v === null || v === undefined || v === "" || !/^\d+$/.test(v)) return null;
  let digits = 2;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency: currency || "USD" }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    digits = 2;
  }
  if (digits === 0) return v;
  const padded = v.padStart(digits + 1, "0");
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

/** "12.3456789" → "12.3457" (numeric(16,4)); null-safe. */
export function decimal4(v: string | null | undefined): string {
  if (!v || !/^-?\d+(\.\d+)?$/.test(v)) return "0";
  const [i, f = ""] = v.split(".");
  if (f.length <= 4) return `${i}.${f.padEnd(4, "0")}`;
  // round half up on the 5th decimal using integer math on the string
  const scaled = BigInt(`${i}${f.slice(0, 4)}`.replace("-", "")) + (Number(f[4]) >= 5 ? BigInt(1) : BigInt(0));
  const str = scaled.toString().padStart(5, "0");
  return `${v.startsWith("-") ? "-" : ""}${str.slice(0, -4)}.${str.slice(-4)}`;
}

export const int = (v: string | null | undefined) => (v && /^\d+$/.test(v) ? Number(v) : 0);

/**
 * Meta returns overlapping action types for the same conversion (omni_*, the
 * generic name and the pixel-specific one). Take ONE by priority so nothing
 * is double counted.
 */
const PRIORITY: Record<string, string[]> = {
  purchase: ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"],
  add_to_cart: ["omni_add_to_cart", "add_to_cart", "offsite_conversion.fb_pixel_add_to_cart"],
  initiate_checkout: ["omni_initiated_checkout", "initiate_checkout", "offsite_conversion.fb_pixel_initiate_checkout"],
  view_content: ["omni_view_content", "view_content", "offsite_conversion.fb_pixel_view_content"],
  landing_page_view: ["omni_landing_page_view", "landing_page_view"],
};

export function pickAction(list: ActionItem[] | null | undefined, kind: keyof typeof PRIORITY): string | null {
  if (!list) return null;
  for (const t of PRIORITY[kind]) {
    const hit = list.find((a) => a.action_type === t);
    if (hit?.value !== undefined) return hit.value;
  }
  return null;
}
