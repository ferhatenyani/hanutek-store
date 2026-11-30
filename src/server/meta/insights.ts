import "server-only";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "../db/client";

/*
 * Meta-ATTRIBUTED performance aggregates, in the AD ACCOUNT currency, exactly
 * as reported by Meta. Ratios are derived from sums (never averaged). These
 * numbers are platform-reported: they are never presented as backend orders
 * or business profitability (that is the finance engine, M4).
 *
 * Reach / frequency are NOT additive across days, so they are only reported
 * per day (raw rows), never summed here.
 */

export interface MetricSums {
  spendAcct: string;
  impressions: number;
  clicks: number;
  linkClicks: number;
  landingPageViews: number;
  viewContent: number;
  addToCart: number;
  initiateCheckout: number;
  purchases: number;
  purchaseValueAcct: string;
}

export const ratio = (num: number, den: number) => (den > 0 ? num / den : null);

/** PURE: derived metrics from sums (null when the denominator is 0 — never 0 or Infinity). */
export function derived(m: MetricSums) {
  const spend = Number(m.spendAcct);
  const value = Number(m.purchaseValueAcct);
  return {
    ctr: ratio(m.clicks, m.impressions),
    linkCtr: ratio(m.linkClicks, m.impressions),
    cpc: ratio(spend, m.clicks),
    cpm: m.impressions > 0 ? (spend / m.impressions) * 1000 : null,
    /** Meta-attributed cost per purchase (NOT backend CPA). */
    cpaMeta: ratio(spend, m.purchases),
    /** Meta-reported ROAS (NOT business profitability). */
    roasMeta: ratio(value, spend),
    lpvRate: ratio(m.landingPageViews, m.linkClicks),
    atcRate: ratio(m.addToCart, m.landingPageViews || m.linkClicks),
    checkoutRate: ratio(m.initiateCheckout, m.addToCart),
    purchaseRate: ratio(m.purchases, m.initiateCheckout),
  };
}

const LEVEL_COLS = {
  account: { key: sql`i.ad_account_id::text`, name: sql`max(a.name)` },
  campaign: { key: sql`i.campaign_id`, name: sql`max(c.name)` },
  adset: { key: sql`i.adset_id`, name: sql`max(s.name)` },
  ad: { key: sql`i.ad_id`, name: sql`max(d.name)` },
} as const;

export async function aggregateInsights(d: DbOrTx, p: { level: keyof typeof LEVEL_COLS; from: string; to: string; accountId?: string }) {
  const col = LEVEL_COLS[p.level];
  const res = await d.execute(sql`
    select ${col.key} as "key", ${col.name} as "name", i.ad_account_id::text as "adAccountId",
      max(a.meta_account_id) as "metaAccountId",
      max(coalesce(a.meta_reported_currency, a.configured_currency)) as "currency",
      max(i.attribution_setting) as "attributionSetting",
      count(distinct i.date)::int as "days",
      sum(i.spend_acct)::text as "spendAcct",
      sum(i.impressions)::bigint::int as "impressions",
      sum(i.clicks)::bigint::int as "clicks",
      sum(i.link_clicks)::bigint::int as "linkClicks",
      sum(i.landing_page_views)::bigint::int as "landingPageViews",
      sum(i.view_content)::int as "viewContent",
      sum(i.add_to_cart)::int as "addToCart",
      sum(i.initiate_checkout)::int as "initiateCheckout",
      sum(i.purchases)::int as "purchases",
      sum(i.purchase_value_acct)::text as "purchaseValueAcct",
      max(i.synced_at) as "syncedAt"
    from meta_insights_daily i
    join meta_ad_accounts a on a.id = i.ad_account_id
    left join meta_campaigns c on c.id = i.campaign_id
    left join meta_adsets s on s.id = i.adset_id
    left join meta_ads d on d.id = i.ad_id
    where i.date between ${p.from} and ${p.to}
      ${p.accountId ? sql`and i.ad_account_id = ${p.accountId}` : sql``}
    group by ${col.key}, i.ad_account_id
    order by sum(i.spend_acct) desc`);
  const rows = (Array.isArray(res) ? res : (res as { rows: unknown[] }).rows) as (MetricSums & Record<string, unknown>)[];
  return {
    level: p.level,
    from: p.from,
    to: p.to,
    basis: "meta_attributed" as const,
    items: rows.map((r) => ({ ...r, spendAcct: r.spendAcct ?? "0", purchaseValueAcct: r.purchaseValueAcct ?? "0", ...derived(r) })),
  };
}
