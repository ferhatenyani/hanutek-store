import Image from "next/image";
import { cn } from "@/lib/utils";

/**
 * The pack's component images as one tile: 1 → full, 2 → side by side,
 * 3 → one tall + two stacked, 4+ → 2×2 (the last cell shows "+N" for the rest).
 * Purely presentational — no shared-element morph names.
 */
export function PackCollage({
  images,
  alt,
  sizes = "160px",
  className,
  priority = false,
}: {
  images: string[];
  alt: string;
  sizes?: string;
  className?: string;
  priority?: boolean;
}) {
  const shown = images.slice(0, 4);
  const extra = images.length - 4;
  const cell = (src: string, i: number, cls?: string) => (
    <div key={`${src}-${i}`} className={cn("relative overflow-hidden bg-[#f3f3ef]", cls)}>
      <Image src={src} alt={i === 0 ? alt : ""} fill sizes={sizes} priority={priority && i === 0} className="object-cover mix-blend-multiply" />
      {extra > 0 && i === 3 && (
        <span className="num absolute inset-0 grid place-items-center bg-foreground/55 text-sm font-bold text-background">+{extra + 1}</span>
      )}
    </div>
  );
  return (
    <div className={cn("grid h-full w-full gap-0.5 overflow-hidden", className)}>
      {shown.length <= 1 && cell(shown[0] ?? "/products/p1.jpg", 0, "h-full w-full")}
      {shown.length === 2 && (
        <div className="grid h-full grid-cols-2 gap-0.5">{shown.map((s, i) => cell(s, i))}</div>
      )}
      {shown.length === 3 && (
        <div className="grid h-full grid-cols-2 grid-rows-2 gap-0.5">
          {cell(shown[0], 0, "row-span-2")}
          {cell(shown[1], 1)}
          {cell(shown[2], 2)}
        </div>
      )}
      {shown.length >= 4 && (
        <div className="grid h-full grid-cols-2 grid-rows-2 gap-0.5">{shown.map((s, i) => cell(s, i))}</div>
      )}
    </div>
  );
}
