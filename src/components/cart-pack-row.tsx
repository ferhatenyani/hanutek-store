"use client";

import Link from "next/link";
import { Trash2 } from "lucide-react";
import type { CartPackLineDTO } from "@/lib/api-types";
import { tr } from "@/lib/catalog-client";
import { cn } from "@/lib/utils";
import { useStore } from "@/lib/store";
import { useI18n } from "@/i18n";
import { QtyStepper } from "@/components/ui/primitives";
import { PackCollage } from "@/components/pack-collage";

/** A pack line in the cart (page and sheet): one price, the contents listed beneath the title. */
export function CartPackRow({ line, compact = false, onNavigate }: { line: CartPackLineDTO; compact?: boolean; onNavigate?: () => void }) {
  const { m, t, price: fmt, locale } = useI18n();
  const { setPackQty, removePack } = useStore();
  const title = tr(line.title, locale);
  const contents = line.items.map((i) => `${i.qty > 1 ? `${i.qty}× ` : ""}${i.name}`).join(" · ");
  return (
    <li className={cn("flex gap-3", compact ? "border-b border-line py-4 last:border-0" : "gap-4 py-5 md:gap-6")} data-testid="cart-pack-row">
      <Link
        href={`/packs/${line.slug}`}
        transitionTypes={["nav-forward"]}
        onClick={onNavigate}
        className={cn("relative shrink-0 overflow-hidden rounded-xl border border-line bg-surface", compact ? "size-20" : "size-24 md:size-28")}
      >
        <PackCollage images={line.images} alt={title} sizes="112px" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-accent-ink rtl:tracking-normal">{m.packs.packLabel}</p>
            <Link
              href={`/packs/${line.slug}`}
              transitionTypes={["nav-forward"]}
              onClick={onNavigate}
              className={cn("block font-medium hover:underline [overflow-wrap:anywhere]", compact ? "text-sm font-semibold leading-snug" : "truncate text-[15px]")}
            >
              {title}
            </Link>
            <p dir="ltr" className="mt-0.5 line-clamp-2 text-xs text-muted rtl:text-right">{contents}</p>
            {!line.available && (
              <p className="mt-0.5 text-xs font-medium text-danger">
                {line.maxQty > 0 ? m.cart.limitedStock.replace("{n}", String(line.maxQty)) : m.packs.soldOut}
              </p>
            )}
            {!compact && (
              <p className="mt-1 text-xs text-faint">
                <span dir="ltr" className="num font-mono">{fmt(line.unitPrice)}</span> · {m.packs.perPack}
                {line.originalPrice > line.unitPrice && (
                  <span className="ms-2 font-medium text-sale-ink">{t("packs.save", { amount: fmt(line.originalPrice - line.unitPrice) })}</span>
                )}
              </p>
            )}
          </div>
          <button
            type="button"
            aria-label={`${m.cart.remove} ${title}`}
            onClick={() => removePack(line.packId)}
            className="-me-2.5 -mt-2.5 grid h-10 w-10 shrink-0 cursor-pointer place-items-center rounded-full text-faint transition-colors duration-150 hover:bg-sale-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30"
          >
            <Trash2 size={compact ? 15 : 16} />
          </button>
        </div>
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2 pt-3">
          <QtyStepper qty={line.qty} onChange={(q) => setPackQty(line.packId, q)} max={Math.max(1, line.maxQty)} />
          <span dir="ltr" className="num font-mono text-[15px] font-medium">{fmt(line.lineTotal)}</span>
        </div>
      </div>
    </li>
  );
}
