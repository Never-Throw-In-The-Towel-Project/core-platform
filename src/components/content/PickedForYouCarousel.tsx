"use client";

import { useState } from "react";
import Link from "next/link";
import type { ContentItem, VideoCategory } from "@/types/database";

/**
 * The Library's "Picked for you" hero carousel (the designers' mockup — the
 * "Four minutes that change the afternoon" row). One curated bank of videos,
 * shown in three member-switchable layouts via the CAROUSEL control:
 *
 *   • STACK  — a LEFT-anchored filmstrip; the focused card hangs at the left,
 *              enlarged + red-bordered with an info block, and the upcoming
 *              cards trail off to the right, dimming with distance; a ‹ › pager
 *              (kept to the right, clear of the lead card) steps the focus.
 *   • ANCHOR — a large red-bordered lead card + a scrolling strip of the rest
 *              (the same shape as the Library's editorial shelves).
 *   • STRIP  — a plain horizontal scroll of equal cards.
 *
 * Client component (it owns the mode + focus state); the page passes the
 * already-fetched items. On the Library's data-surface="ink" scope every token
 * resolves to the ink palette. Renders nothing when there's nothing to show.
 */

type Mode = "stack" | "anchor" | "strip";

const MODES: { key: Mode; label: string }[] = [
  { key: "stack", label: "Stack" },
  { key: "anchor", label: "Anchor" },
  { key: "strip", label: "Strip" },
];

const CATEGORY_LABEL: Record<VideoCategory, string> = {
  mental_fitness: "Mental Fitness",
  physical_fitness: "Physical Fitness",
  nutrition: "Nutrition",
  tools_tips: "Tools & Tips",
};

function formatDuration(seconds: number | null): string | null {
  if (!seconds || seconds <= 0) return null;
  return `${Math.round(seconds / 60)} min`;
}

/** A short topic-ish label above a card: the first tag, else the category. */
function eyebrowFor(item: ContentItem): string {
  if (item.tags.length > 0) return item.tags[0];
  if (item.category && CATEGORY_LABEL[item.category as VideoCategory]) return CATEGORY_LABEL[item.category as VideoCategory];
  return "Watch";
}

export function PickedForYouCarousel({ items }: { items: ContentItem[] }) {
  const [mode, setMode] = useState<Mode>("stack");
  // Start on the first card: left-anchored, the lead pick hangs at the left edge.
  const [focus, setFocus] = useState(0);

  if (items.length === 0) return null;

  return (
    <section aria-label="Picked for you">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <p className="text-[11px] font-extrabold uppercase tracking-[0.18em] text-brand-accent-light-2">
            Start here · Picked for you
          </p>
          <h2 className="mt-1 text-2xl font-extrabold tracking-tight sm:text-4xl">
            Four minutes that change the afternoon
          </h2>
        </div>

        {/* CAROUSEL layout toggle. */}
        <div className="flex shrink-0 flex-wrap items-center gap-2 text-[11px] font-extrabold uppercase tracking-wide">
          <span className="text-muted">Carousel</span>
          <div className="flex border border-rule-border" role="group" aria-label="Carousel layout">
            {MODES.map((m) => {
              const active = mode === m.key;
              return (
                <button
                  key={m.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setMode(m.key)}
                  className={`px-3 py-3 transition-colors sm:py-1.5 ${
                    active ? "bg-brand-accent text-brand-accent-foreground" : "text-muted hover:text-foreground"
                  }`}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="mt-3 border-t border-brand-accent" />

      <div className="mt-6">
        {mode === "stack" ? (
          <StackCarousel items={items} focus={focus} setFocus={setFocus} />
        ) : mode === "anchor" ? (
          <AnchorCarousel items={items} />
        ) : (
          <StripCarousel items={items} />
        )}
      </div>
    </section>
  );
}

/* --------------------------------------------------------------------------- */

// A forward window of card positions from the focus: the focused card leads at
// the LEFT, then the upcoming cards trail to the right. Invisible spacers stand
// in past the end so the row stays left-anchored near the last card — no scroll
// maths, no reflow.
const WINDOW = [0, 1, 2, 3];

function StackCarousel({
  items,
  focus,
  setFocus,
}: {
  items: ContentItem[];
  focus: number;
  setFocus: (n: number) => void;
}) {
  const safeFocus = Math.min(Math.max(focus, 0), items.length - 1);

  return (
    <div className="relative overflow-hidden pr-24">
      {/* Left-anchored: the focused card hangs at the container's left edge
          (aligned with the heading), upcoming cards trail to the right. */}
      <div className="flex items-start justify-start gap-4">
        {WINDOW.map((offset) => {
          const idx = safeFocus + offset;
          // Narrower on phones so the lead card hangs cleanly and a trailing
          // sliver still peeks; the sm: widths restore the roomy desktop row.
          const width = offset === 0 ? "w-52 sm:w-80" : offset === 1 ? "w-40 sm:w-56" : "w-40 sm:w-52";
          // Only the lead + first trailing card show on phones; the rest peek on sm+.
          const hideOnMobile = offset >= 2 ? "hidden sm:block" : "";

          // Only the end can run past the list now (the window is forward-only),
          // so a spacer there keeps the row left-anchored without reflow.
          if (idx >= items.length) {
            return <div key={offset} className={`${hideOnMobile} ${width} shrink-0`} aria-hidden />;
          }
          const item = items[idx];

          if (offset === 0) {
            // max-w-full: at 320px the row (after pr-24) is only ~176px wide, so an
            // uncapped w-52 lead would slide under the ‹ › pager in the gutter.
            return (
              <div key={offset} className={`${width} max-w-full shrink-0`}>
                <LinkTile item={item} height="h-[22rem]" focused showInfo />
              </div>
            );
          }

          // Trailing cards dim progressively with distance from the lead.
          const dim = offset === 1 ? "opacity-70" : offset === 2 ? "opacity-50" : "opacity-40";
          const height = offset === 1 ? "h-[19rem]" : offset === 2 ? "h-[18rem]" : "h-[17rem]";
          return (
            <div key={offset} className={`${hideOnMobile} ${width} shrink-0 ${dim} transition-opacity hover:opacity-100`}>
              <button
                type="button"
                onClick={() => setFocus(idx)}
                aria-label={`Focus ${item.title}`}
                className="group block w-full border border-rule-border text-left"
              >
                <TileVisual item={item} height={height} />
              </button>
            </div>
          );
        })}
      </div>

      {/* The ‹ › pager lives in the right gutter, clear of the lead card. */}
      {items.length > 1 && (
        <div className="absolute right-0 top-36 flex items-center gap-1.5">
          <StackArrow dir="prev" disabled={safeFocus === 0} onClick={() => setFocus(Math.max(0, safeFocus - 1))} />
          <StackArrow
            dir="next"
            disabled={safeFocus === items.length - 1}
            onClick={() => setFocus(Math.min(items.length - 1, safeFocus + 1))}
          />
        </div>
      )}
    </div>
  );
}

function StackArrow({ dir, disabled, onClick }: { dir: "prev" | "next"; disabled: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={dir === "prev" ? "Previous" : "Next"}
      className="flex h-11 w-11 items-center justify-center border-2 border-brand-accent bg-background text-lg font-extrabold text-brand-accent-light transition-colors hover:bg-brand-accent hover:text-brand-accent-foreground disabled:opacity-30 disabled:hover:bg-background disabled:hover:text-brand-accent-light"
    >
      {dir === "prev" ? "‹" : "›"}
    </button>
  );
}

// The scrolling rows (Anchor's strip, Strip mode). Below lg they bleed through
// the Library's px-6 gutter to the screen edges -- padding + scroll-padding keep
// the first card aligned with the page -- so a card isn't cut off mid-gutter.
const STRIP_SCROLLER =
  "-mx-6 flex snap-x snap-proximity scroll-px-6 gap-4 overflow-x-auto overscroll-x-contain px-6 pb-2 lg:mx-0 lg:scroll-px-0 lg:px-0";

function AnchorCarousel({ items }: { items: ContentItem[] }) {
  const [anchor, ...rest] = items;
  return (
    <div className="grid gap-4 lg:grid-cols-[24rem_minmax(0,1fr)]">
      <LinkTile item={anchor} height="h-[22rem]" focused showInfo />
      {rest.length > 0 && (
        <div className={STRIP_SCROLLER}>
          {rest.map((item) => (
            <div key={item.id} className="w-56 shrink-0 snap-start">
              <LinkTile item={item} height="h-[19rem]" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StripCarousel({ items }: { items: ContentItem[] }) {
  return (
    <div className={STRIP_SCROLLER}>
      {items.map((item) => (
        <div key={item.id} className="w-56 shrink-0 snap-start">
          <LinkTile item={item} height="h-[19rem]" />
        </div>
      ))}
    </div>
  );
}

/* --------------------------------------------------------------------------- */

/** A card that links to its watch page: the dark tile, plus (when `showInfo`)
 *  the eyebrow / title / description block beneath it. `focused` paints the red
 *  border. */
function LinkTile({
  item,
  height,
  focused,
  showInfo,
}: {
  item: ContentItem;
  height: string;
  focused?: boolean;
  showInfo?: boolean;
}) {
  const border = focused ? "border-2 border-brand-accent" : "border border-rule-border";
  return (
    <Link href={`/content/${item.id}`} className={`group block ${border}`}>
      <TileVisual item={item} height={height} />
      {showInfo && (
        <div className="border-t-2 border-brand-accent p-4">
          <p className="text-[11px] font-extrabold uppercase tracking-[0.16em] text-brand-accent-light-2">
            {eyebrowFor(item)}
          </p>
          <p className="mt-1 font-extrabold leading-tight tracking-tight break-words">{item.title}</p>
          {item.summary && <p className="mt-1 line-clamp-2 text-sm text-muted">{item.summary}</p>}
        </div>
      )}
    </Link>
  );
}

/** The dark editorial tile: a big uppercase title over a dimmed poster, a WATCH
 *  chip + duration and a red play square at the foot. */
function TileVisual({ item, height }: { item: ContentItem; height: string }) {
  const duration = formatDuration(item.duration_seconds);
  return (
    <div className={`relative flex ${height} flex-col justify-between overflow-hidden bg-background p-5`}>
      {item.thumbnail_url && (
        // eslint-disable-next-line @next/next/no-img-element -- remote poster URL, not a local/optimizable asset
        <img
          src={item.thumbnail_url}
          alt=""
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover opacity-20 transition-opacity duration-300 group-hover:opacity-30"
        />
      )}
      <h3 className="relative text-xl font-extrabold uppercase leading-[0.95] tracking-tight break-words sm:text-2xl">
        {item.title}
      </h3>
      <div className="relative mt-auto flex items-center justify-between pt-6">
        <span className="flex items-center gap-2">
          <span className="bg-brand-accent px-2 py-1 text-[10px] font-extrabold uppercase tracking-wide text-brand-accent-foreground">
            Watch
          </span>
          {duration && <span className="text-xs font-semibold text-muted-on-ink-2">{duration}</span>}
        </span>
        <span className="flex h-9 w-9 items-center justify-center bg-brand-accent text-brand-accent-foreground transition-transform duration-200 group-hover:scale-110">
          <svg viewBox="0 0 24 24" className="ml-0.5 h-4 w-4" fill="currentColor" aria-hidden="true">
            <path d="M8 5v14l11-7z" />
          </svg>
        </span>
      </div>
    </div>
  );
}
