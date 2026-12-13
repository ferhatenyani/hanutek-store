"use client";

import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { Check, Eye, Plus, ShoppingBag } from "lucide-react";
import type { PackDTO } from "@/lib/api-types";
import { tr } from "@/lib/catalog-client";
import { cn } from "@/lib/utils";
import { useStore } from "@/lib/store";
import { useToast } from "@/components/ui/toast";
import { useI18n } from "@/i18n";
import { Badge, buttonClasses } from "@/components/ui/primitives";
import { Sheet } from "@/components/ui/sheet";
import { useMediaQuery } from "@/lib/use-media-query";
import { PackCollage } from "@/components/pack-collage";

/** The component list shared by the contents sheet and the pack page. */
export function PackContents({ pack, onNavigate }: { pack: PackDTO; onNavigate?: () => void }) {
  const { t, m, price: fmt, locale } = useI18n();
  return (
    <ul className="divide-y divide-line">
      {pack.items.map((it) => (
        <li key={it.variantId} className="flex items-center gap-3 py-3">
          <Link href={`/products/${it.slug}`} onClick={onNavigate} className="relative size-16 shrink-0 overflow-hidden rounded-xl border border-line bg-[#f3f3ef]">
            <Image src={it.image} alt={it.name} fill sizes="64px" className="object-cover mix-blend-multiply" />
          </Link>
          <div className="min-w-0 flex-1">
            <Link href={`/products/${it.slug}`} onClick={onNavigate} dir="ltr" className="block truncate text-sm font-medium hover:underline rtl:text-right">
              {it.name}
            </Link>
            <p className="mt-0.5 truncate text-xs text-muted">{tr(it.variantLabel, locale)}</p>
            {!it.available && <p className="mt-0.5 text-xs font-medium text-danger">{m.packs.componentOut}</p>}
          </div>
          <div className="shrink-0 text-end">
            {it.qty > 1 && <p dir="ltr" className="num font-mono text-xs text-muted">{t("packs.unitsLabel", { n: it.qty })}</p>}
            <p dir="ltr" className="num font-mono text-xs text-faint line-through">{fmt(it.unitPrice * it.qty)}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

function ContentsSheet({ pack, open, onClose, onAdd, added }: { pack: PackDTO; open: boolean; onClose: () => void; onAdd: () => void; added: boolean }) {
  const { t, m, price: fmt, locale, isRTL } = useI18n();
  const isDesktop = useMediaQuery("(min-width: 1024px)");
  return (
    <Sheet open={open} onClose={onClose} side={isDesktop ? (isRTL ? "left" : "right") : "bottom"} title={tr(pack.title, locale)} showTitleBar>
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex-1 overflow-y-auto px-5 pb-2">
          <p className="mt-3 text-xs font-medium uppercase tracking-[0.12em] text-faint rtl:tracking-normal">{m.packs.includes} · {t("packs.contains", { n: pack.items.length })}</p>
          <PackContents pack={pack} onNavigate={onClose} />
        </div>
        <div className="space-y-3 border-t border-line p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <div className="flex items-baseline justify-between">
            <span className="text-sm text-muted">{pack.savings > 0 ? t("packs.save", { amount: fmt(pack.savings) }) : m.packs.packLabel}</span>
            <span className="flex items-baseline gap-2">
              {pack.savings > 0 && <span dir="ltr" className="num text-xs text-faint line-through">{fmt(pack.originalPrice)}</span>}
              <span dir="ltr" className="num font-display text-xl font-bold">{fmt(pack.price)}</span>
            </span>
          </div>
          <button type="button" onClick={onAdd} disabled={!pack.inStock} className={cn(buttonClasses("primary", "lg"), "w-full")}>
            {added ? <Check size={16} /> : <ShoppingBag size={16} />} {!pack.inStock ? m.packs.soldOut : added ? m.common.added : m.common.addToCart}
          </button>
          <Link href={`/packs/${pack.slug}`} onClick={onClose} className={cn(buttonClasses("ghost", "md"), "w-full")}>
            {m.packs.viewPack}
          </Link>
        </div>
      </div>
    </Sheet>
  );
}

/**
 * A pack: a collage of what's inside on one side; title, pitch, the included
 * products, the fixed price (with what you save) and the add button on the other.
 * The eye button opens the full contents; the title opens the pack page.
 */
export function PackCard({ pack, priority = false }: { pack: PackDTO; priority?: boolean }) {
  const { addPackToCart, cart } = useStore();
  const toast = useToast();
  const { t, m, price: fmt, locale } = useI18n();
  const [added, setAdded] = useState(false);
  const [open, setOpen] = useState(false);
  const title = tr(pack.title, locale);
  const inCart = cart.packs.find((p) => p.packId === pack.id)?.qty ?? 0;

  const add = () => {
    if (!pack.inStock) return;
    setAdded(true);
    window.setTimeout(() => setAdded(false), 1400);
    addPackToCart(pack.id).then(
      () => toast(t("cart.added", { name: title })),
      () => {
        setAdded(false);
        toast(m.common.actionFailed);
      },
    );
  };

  return (
    <article
      className="group relative flex h-full overflow-hidden rounded-card border border-line bg-surface transition-colors duration-150 hover:border-faint"
      data-testid="pack-card"
    >
      <div className="relative w-[38%] max-w-[170px] shrink-0 self-stretch p-2.5 sm:p-3">
        <div className="relative h-full min-h-[150px] overflow-hidden rounded-xl">
          <PackCollage images={pack.images} alt={title} sizes="(min-width: 64rem) 170px, 40vw" priority={priority} />
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={`${m.packs.viewContents} — ${title}`}
            className="absolute start-1/2 top-1/2 z-10 grid size-10 -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-foreground/70 text-background shadow-lg backdrop-blur-sm transition-[transform,background-color] duration-200 hover:scale-105 hover:bg-foreground/85 rtl:translate-x-1/2"
          >
            <Eye size={18} />
          </button>
          {pack.savingsPct > 0 && (
            <div className="absolute start-1.5 top-1.5 z-10">
              <Badge tone="sale"><span dir="ltr">−{pack.savingsPct}%</span></Badge>
            </div>
          )}
        </div>
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-between gap-3 py-3 pe-3 sm:py-4 sm:pe-4">
        <div className="min-w-0">
          <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-accent-ink rtl:tracking-normal">
            {m.packs.packLabel} · {t("packs.contains", { n: pack.items.length })}
          </p>
          <h3 className="mt-1 line-clamp-2 text-[15px] font-semibold leading-snug text-foreground [overflow-wrap:anywhere] sm:text-base">
            <Link href={`/packs/${pack.slug}`} transitionTypes={["nav-forward"]} className="after:absolute after:inset-0 after:content-[''] focus-visible:outline-none">
              {title}
            </Link>
          </h3>
          <p className="mt-1 line-clamp-2 text-[12.5px] leading-snug text-muted">{tr(pack.description, locale)}</p>
          <div className="no-scrollbar relative z-10 mt-2 flex gap-1.5 overflow-x-auto">
            {pack.items.map((it) => (
              <span key={it.variantId} dir="ltr" className="shrink-0 whitespace-nowrap rounded-md bg-accent-soft px-2 py-1 text-[11px] font-medium text-accent-ink">
                {it.qty > 1 ? `${it.qty}× ` : ""}{it.name}
              </span>
            ))}
          </div>
        </div>

        <div>
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span dir="ltr" className="num font-display text-lg font-bold text-foreground">{fmt(pack.price)}</span>
            {pack.savings > 0 && <span dir="ltr" className="num text-xs text-faint line-through">{fmt(pack.originalPrice)}</span>}
          </div>
          {pack.savings > 0 && <p className="mt-0.5 text-[11.5px] font-medium text-sale-ink">{t("packs.save", { amount: fmt(pack.savings) })}</p>}
          <button
            type="button"
            onClick={add}
            disabled={!pack.inStock}
            aria-label={pack.inStock ? `${t("common.addToCart")} — ${title}` : `${m.packs.soldOut} — ${title}`}
            className={cn(
              "relative z-10 mt-2.5 flex h-10 w-full cursor-pointer items-center justify-center gap-2 rounded-full text-[13px] font-semibold disabled:cursor-not-allowed disabled:opacity-50",
              "transition-colors duration-150 active:scale-[0.98]",
              added ? "bg-volt text-foreground" : "bg-accent text-white hover:bg-accent-ink",
            )}
          >
            {added ? <Check size={15} /> : <Plus size={15} />}
            {!pack.inStock ? m.packs.soldOut : added ? m.common.added : inCart > 0 ? `${m.common.addToCart} (${inCart})` : m.common.addToCart}
          </button>
        </div>
      </div>

      <ContentsSheet pack={pack} open={open} onClose={() => setOpen(false)} onAdd={add} added={added} />
    </article>
  );
}
