"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * The horizontally-scrolling strip of a Library shelf, with ‹ › buttons so a
 * mouse user can browse left to right without dragging a scrollbar. Touch users
 * swipe as before (the buttons are hidden below sm). Each button shows only
 * while there's more to see in its direction, and pages by roughly one view's
 * width; cards snap to their left edge so a page never stops mid-card.
 *
 * The cards themselves are server-rendered children — this only owns the
 * scroll position.
 */
export function ShelfStrip({ label, children }: { label: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // 2px of slack absorbs sub-pixel rounding at either end.
    setCanPrev(el.scrollLeft > 2);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    el.addEventListener("scroll", update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      observer.disconnect();
    };
  }, [update]);

  const page = (dir: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollBy({ left: dir * el.clientWidth * 0.9, behavior: reduceMotion ? "auto" : "smooth" });
  };

  return (
    <div className="relative min-w-0">
      <div
        ref={ref}
        // Below lg the strip is full-width under the anchor card, so it bleeds
        // through the Library's px-6 gutter to the screen edges (padding +
        // scroll-padding keep the first card aligned with the page). At lg it
        // sits in the shelf's second grid column and stays inside it.
        className="-mx-6 flex snap-x snap-proximity scroll-px-6 gap-4 overflow-x-auto overscroll-x-contain px-6 pb-2 lg:mx-0 lg:scroll-px-0 lg:px-0 [&>*]:snap-start"
      >
        {children}
      </div>
      {canPrev && <StripButton dir="prev" label={label} onClick={() => page(-1)} />}
      {canNext && <StripButton dir="next" label={label} onClick={() => page(1)} />}
    </div>
  );
}

function StripButton({ dir, label, onClick }: { dir: "prev" | "next"; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={dir === "prev" ? `Scroll ${label} left` : `Scroll ${label} right`}
      // Sits over the poster band (cards are aspect-video at w-52/w-56 ≈ 117–126px tall).
      className={`absolute top-10 hidden h-11 w-11 items-center justify-center border-2 border-brand-accent bg-background text-lg font-extrabold text-brand-accent-light shadow-lg transition-colors hover:bg-brand-accent hover:text-brand-accent-foreground sm:flex ${
        dir === "prev" ? "left-1" : "right-1"
      }`}
    >
      <span aria-hidden="true">{dir === "prev" ? "‹" : "›"}</span>
    </button>
  );
}
