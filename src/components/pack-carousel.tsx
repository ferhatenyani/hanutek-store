"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PackDTO } from "@/lib/api-types";
import { cn } from "@/lib/utils";
import { useI18n } from "@/i18n";
import { PackCard } from "@/components/pack-card";

/**
 * Horizontal, scroll-snapping carousel of packs: one slide on phones, two on
 * desktop. Arrow buttons and dots drive the same native scroller, so touch,
 * trackpad and keyboard scrolling all stay in sync. RTL-aware.
 */
export function PackCarousel({ packs, className, scrollKey }: { packs: PackDTO[]; className?: string; scrollKey?: string }) {
  const { t, m, isRTL } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const [edges, setEdges] = useState({ start: true, end: false });

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const pos = Math.abs(el.scrollLeft);
    setEdges({ start: pos <= 4, end: pos >= max - 4 });
    const first = el.firstElementChild as HTMLElement | null;
    if (!first) return;
    const step = first.offsetWidth + (parseFloat(getComputedStyle(el).columnGap) || 0);
    setActive(pos >= max - 4 ? packs.length - 1 : Math.min(packs.length - 1, Math.round(pos / Math.max(1, step))));
  }, [packs.length]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const raf = requestAnimationFrame(measure);
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [measure]);

  const sign = isRTL ? -1 : 1;
  const goTo = (i: number) => {
    const el = ref.current;
    const first = el?.firstElementChild as HTMLElement | null;
    if (!el || !first) return;
    const step = first.offsetWidth + (parseFloat(getComputedStyle(el).columnGap) || 0);
    el.scrollTo({ left: sign * i * step, behavior: "smooth" });
  };
  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: sign * dir * el.clientWidth * 0.9, behavior: "smooth" });
  };

  if (packs.length === 0) return null;
  const arrow =
    "absolute top-1/2 z-20 hidden size-10 -translate-y-1/2 cursor-pointer place-items-center rounded-full border border-line bg-surface/95 text-foreground shadow-card backdrop-blur-sm transition-[opacity,background-color] duration-150 hover:bg-background md:grid";

  return (
    <div className={cn("relative", className)} data-testid="pack-carousel">
      <div
        ref={ref}
        onScroll={measure}
        data-scroll-key={scrollKey}
        className="no-scrollbar -mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain px-4 pb-2 [scroll-padding-inline:1rem] md:mx-0 md:gap-5 md:px-0 md:[scroll-padding-inline:0]"
      >
        {packs.map((p, i) => (
          <div key={p.id} className="w-[min(88vw,420px)] shrink-0 snap-start md:w-[calc((100%-1.25rem)/2)]">
            <PackCard pack={p} priority={i < 1} />
          </div>
        ))}
      </div>

      {packs.length > 1 && (
        <>
          <button type="button" onClick={() => page(-1)} aria-label={m.packs.scrollPrev} className={cn(arrow, "-start-4", edges.start && "pointer-events-none opacity-0")}>
            {isRTL ? <ChevronRight size={18} /> : <ChevronLeft size={18} />}
          </button>
          <button type="button" onClick={() => page(1)} aria-label={m.packs.scrollNext} className={cn(arrow, "-end-4", edges.end && "pointer-events-none opacity-0")}>
            {isRTL ? <ChevronLeft size={18} /> : <ChevronRight size={18} />}
          </button>
          <div className="mt-3 flex justify-center gap-1.5" role="group" aria-label={m.packs.eyebrow}>
            {packs.map((p, i) => (
              <button
                key={p.id}
                type="button"
                onClick={() => goTo(i)}
                aria-label={t("packs.goTo", { n: i + 1 })}
                aria-current={i === active}
                className={cn("h-1.5 cursor-pointer rounded-full transition-all duration-200", i === active ? "w-5 bg-accent" : "w-1.5 bg-line hover:bg-faint")}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
