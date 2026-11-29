import "server-only";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "../../db/client";

type Rows<T> = { rows: T[] } | T[];
const rowsOf = <T>(r: unknown) => (Array.isArray(r) ? (r as T[]) : (r as { rows: T[] }).rows);

/**
 * Read-only Conversions API health report.
 *  - duplicatePurchases must always be 0 (unique constraint);
 *  - purchasesWithoutConsent = orders whose Purchase was NOT sent (no consent);
 *  - ordersAttributedToAd = backend attribution via the recommended URL parameters.
 */
export async function capiDiagnostics(d: DbOrTx, days: number) {
  const since = sql`now() - make_interval(days => ${days})`;
  const [byStatus, errors, dup, coverage, oldest] = await Promise.all([
    d.execute(sql`select event_name as "eventName", status, count(*)::int as n from capi_events where created_at >= ${since} group by 1, 2 order by 1, 2`),
    d.execute(
      sql`select event_id as "eventId", event_name as "eventName", status, attempts, last_error as "lastError", created_at as "createdAt" from capi_events where last_error is not null order by created_at desc limit 20`,
    ),
    d.execute(sql`select count(*)::int as n from (select order_id from capi_events where event_name = 'Purchase' and order_id is not null group by order_id having count(*) > 1) x`),
    d.execute(sql`select
        (select count(*)::int from orders o where o.placed_at >= ${since}) as "orders",
        (select count(*)::int from capi_events e where e.event_name = 'Purchase' and e.created_at >= ${since}) as "purchaseRows",
        (select count(*)::int from capi_events e where e.event_name = 'Purchase' and e.status = 'skipped_no_consent' and e.created_at >= ${since}) as "withoutConsent",
        (select count(*)::int from order_attributions a join orders o on o.id = a.order_id where o.placed_at >= ${since} and a.meta_ad_id is not null) as "attributedToAd"`),
    d.execute(sql`select min(created_at) as "oldestPending" from capi_events where status in ('pending', 'failed')`),
  ]);
  const c = rowsOf<Record<string, number>>(coverage)[0];
  return {
    days,
    byStatus: rowsOf<{ eventName: string; status: string; n: number }>(byStatus),
    recentErrors: rowsOf<Record<string, unknown>>(errors),
    duplicatePurchases: Number(rowsOf<{ n: number }>(dup)[0]?.n ?? 0),
    orders: Number(c?.orders ?? 0),
    purchaseRows: Number(c?.purchaseRows ?? 0),
    purchasesWithoutConsent: Number(c?.withoutConsent ?? 0),
    ordersAttributedToAd: Number(c?.attributedToAd ?? 0),
    oldestPending: rowsOf<{ oldestPending: string | null }>(oldest)[0]?.oldestPending ?? null,
  };
}

export type { Rows };
