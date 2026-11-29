import { route } from "@/server/lib/http";
import { actorOf, inTx } from "@/server/lib/route-helpers";
import { z } from "zod";
import { getDb } from "@/server/db/client";
import { accountCurrencySchema } from "@/server/validation-finance";
import { currencyHistory, setAccountCurrency } from "@/server/finance/fx";

const id = (p: { id: string }) => z.string().uuid().parse(p.id);

export const GET = route<{ id: string }>({ auth: { permission: "finance:read" } }, async (ctx) => ({ items: await currencyHistory(await getDb(), id(ctx.params)) }));

/** The ad account's currency from a date (the admin's choice; never assumed). */
export const POST = route<{ id: string }>({ auth: { permission: "finance:write" } }, async (ctx) => {
  const body = await ctx.body(accountCurrencySchema);
  return inTx((tx) => setAccountCurrency(tx, id(ctx.params), body, actorOf(ctx)));
});
