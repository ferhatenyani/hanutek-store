"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Banknote, ChevronLeft, ShoppingBag, Zap } from "lucide-react";
import type { PackDTO } from "@/lib/api-types";
import { tr } from "@/lib/catalog-client";
import { useStore } from "@/lib/store";
import { useI18n } from "@/i18n";
import { Badge, Button, QtyStepper, SectionHead } from "@/components/ui/primitives";
import { useToast } from "@/components/ui/toast";
import { NavTransition, stampNav } from "@/components/nav-transition";
import { backIfPrevious } from "@/components/product-morph";
import { PackCollage } from "@/components/pack-collage";
import { PackContents } from "@/components/pack-card";
import { PackCarousel } from "@/components/pack-carousel";

export function PackDetail({ pack, related }: { pack: PackDTO; related: PackDTO[] }) {
  const { t, m, price: fmt, locale } = useI18n();
  const router = useRouter();
  const { addPackToCart } = useStore();
  const toast = useToast();
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const title = tr(pack.title, locale);
  const soldOut = !pack.inStock;
  const maxQty = Math.max(1, pack.maxQty);

  const put = async () => {
    if (soldOut || busy) return false;
    setBusy(true);
    try {
      await addPackToCart(pack.id, Math.min(qty, maxQty));
      return true;
    } catch {
      toast(m.common.actionFailed);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    if (await put()) toast(`${title} · ${m.product.addedToCart}`);
  };
  const buyNow = async () => {
    if (!(await put())) return;
    stampNav(window.location.pathname, "/cart", "nav-forward");
    router.push("/cart#checkout", { transitionTypes: ["nav-forward"] });
  };

  return (
    <NavTransition>
      <div className="mx-auto max-w-6xl px-4 pt-6 pb-16 md:px-6 md:pt-10 md:pb-24">
        <nav className="mb-6 flex items-center gap-1.5 text-xs text-muted" aria-label={m.common.breadcrumb}>
          <Link href="/" transitionTypes={["nav-back"]} onClick={(e) => backIfPrevious(e, "/")} className="flex items-center gap-1 transition-colors duration-150 hover:text-foreground">
            <ChevronLeft size={13} className="rtl:rotate-180" /> {m.nav.home}
          </Link>
          <span className="text-faint">/</span>
          <Link href="/products?view=packs" transitionTypes={["nav-back"]} onClick={(e) => backIfPrevious(e, "/products?view=packs")} className="transition-colors duration-150 hover:text-foreground">
            {m.packs.listingTitle}
          </Link>
          <span className="text-faint">/</span>
          <span className="max-w-40 truncate text-foreground">{title}</span>
        </nav>

        <div className="grid gap-10 md:grid-cols-2 md:gap-14">
          <div className="min-w-0">
            <div className="relative aspect-square overflow-hidden rounded-card border border-line bg-surface">
              <PackCollage images={pack.images} alt={title} sizes="(min-width: 48rem) 50vw, 100vw" priority className="gap-1" />
            </div>
            <div className="mt-4 flex flex-wrap gap-1.5">
              {pack.savingsPct > 0 && <Badge tone="sale"><span dir="ltr">−{pack.savingsPct}%</span></Badge>}
              <Badge tone="dark">{m.packs.packLabel}</Badge>
            </div>
          </div>

          <div className="min-w-0">
            <p className="font-mono text-[11px] uppercase tracking-[0.18em] text-accent-ink rtl:tracking-normal">
              {m.packs.packLabel} · {t("packs.contains", { n: pack.items.length })}
            </p>
            <h1 className="mt-2 text-balance text-3xl font-semibold tracking-tight text-foreground [overflow-wrap:anywhere] md:text-4xl rtl:tracking-normal">{title}</h1>
            <p className="mt-3 whitespace-pre-line text-[15px] leading-relaxed text-muted">{tr(pack.description, locale)}</p>

            <div className="mt-5 flex flex-wrap items-baseline gap-3">
              <span dir="ltr" className="num font-display text-2xl font-semibold text-foreground">{fmt(pack.price)}</span>
              {pack.savings > 0 && (
                <>
                  <span dir="ltr" className="num font-mono text-sm text-faint line-through">{fmt(pack.originalPrice)}</span>
                  <Badge tone="sale">{t("packs.save", { amount: fmt(pack.savings) })}</Badge>
                </>
              )}
            </div>

            <div className="mt-6">
              <h2 className="mb-1 text-xs font-medium uppercase tracking-[0.12em] text-muted rtl:tracking-normal">{m.packs.includes}</h2>
              <div className="border-y border-line">
                <PackContents pack={pack} />
              </div>
              {soldOut && <p className="mt-3 text-sm font-medium text-danger">{m.packs.soldOut}</p>}
            </div>

            <div className="mt-8 rounded-card border border-line bg-surface/60 p-4 sm:p-5">
              <div className="flex items-center gap-3">
                <QtyStepper qty={qty} onChange={setQty} max={maxQty} />
                <Button onClick={add} variant="outline" className="flex-1 gap-2" disabled={soldOut || busy}>
                  <ShoppingBag size={16} /> {soldOut ? m.packs.soldOut : m.product.addToCart}
                </Button>
              </div>
              <div className="my-3 flex items-center gap-3" aria-hidden>
                <span className="h-px flex-1 bg-line" />
                <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-faint rtl:tracking-normal">{m.product.orDivider}</span>
                <span className="h-px flex-1 bg-line" />
              </div>
              <Button onClick={buyNow} size="lg" className="w-full gap-2" disabled={soldOut || busy}>
                <Zap size={16} /> {m.product.buyNow} · <span dir="ltr" className="num">{fmt(pack.price * qty)}</span>
              </Button>
              <p className="mt-3 text-xs leading-relaxed text-muted">{m.product.actionsHint}</p>
              <p className="mt-2 flex items-center gap-1.5 text-[11px] font-medium text-accent-ink">
                <Banknote size={12} aria-hidden /> {m.product.codNote}
              </p>
            </div>
          </div>
        </div>

        {related.length > 0 && (
          <section className="mt-16">
            <SectionHead eyebrow={m.packs.eyebrow} title={m.packs.relatedTitle} className="mb-6 md:mb-8" />
            <PackCarousel packs={related} />
          </section>
        )}
      </div>
    </NavTransition>
  );
}
