import type { ContentItem } from "@/types/database";
import { ContentCard } from "@/components/content/ContentCard";

/**
 * The day-of-week carousel -- a horizontal bank of content tagged for today's
 * weekday, rotated so a different item leads each real ISO week (see
 * lib/content/rotation.ts). Renders nothing when there's no content for the
 * day, so it never leaves an empty slot. Presentational: the caller does the
 * query, rotation, and channel scoping (via RLS). Uses the shared ContentCard so
 * the picks read consistently with the results grid below.
 */
export function DayCarousel({ dayLabel, items }: { dayLabel: string; items: ContentItem[] }) {
  if (items.length === 0) return null;

  return (
    <section aria-label={`${dayLabel} picks`} className="border-b border-rule-hairline pb-8">
      <p className="text-[11px] font-extrabold uppercase tracking-[0.18em] text-brand-accent-deep">{dayLabel}</p>
      <h2 className="mt-1 text-xl font-extrabold tracking-tight">This week’s {dayLabel} picks</h2>

      {/* Wide row scrolls inside its own container so the page body never scrolls sideways.
          Below lg it bleeds through Today's px-5 gutter to the screen edges (padding +
          scroll-padding keep the first card aligned with the page), and the w-56 card
          leaves a visible peek of the next one on a 320px phone. */}
      <ul className="-mx-5 mt-4 flex snap-x snap-proximity scroll-px-5 gap-4 overflow-x-auto overscroll-x-contain px-5 pb-1 lg:mx-0 lg:scroll-px-0 lg:px-0">
        {items.map((item, i) => (
          <li key={item.id} className="w-56 shrink-0 snap-start sm:w-64">
            <ContentCard item={item} badge={i === 0 ? "This week’s pick" : undefined} />
          </li>
        ))}
      </ul>
    </section>
  );
}
