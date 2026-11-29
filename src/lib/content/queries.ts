import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Challenge, ContentItem, ContentStage, VideoCategory, WorkoutSetting } from "@/types/database";
import { escapeFilterValue } from "@/lib/supabase/filterEscape";
import { listPublishedChallenges, getChallengeDays } from "@/lib/challenges/queries";

/** A curated shelf's "under 3 minutes" / "read & download" facet. These aren't
 *  columns -- they're derived: short = a positive duration <= 3 min; reads =
 *  document-type items. Kept as a small closed set so the grid's "See all N"
 *  views reuse the same list+count path as search and category. */
export type ContentFilter = "short" | "reads";

/** Seconds under which a video counts as "quick" for the Under 3 minutes shelf. */
export const SHORT_MAX_SECONDS = 180;

// createClient() is typed with a schema union; content lives in `public`, but
// callers pass whichever client instance they already have, same pattern as
// lib/community/queries.ts and lib/community/imageUpload.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any, any>;

/** A page of Library results plus the exact total for the same filter, so the
 *  grid can show "N of M shown" and decide whether a "Load more" is needed. */
export type ContentPage = { items: ContentItem[]; total: number };

/**
 * The Content Library list. Published items only; channel visibility is
 * enforced by the `content_items` RLS policy for the caller's own session
 * (global items, plus anything placed on the caller's company) -- this query
 * doesn't and shouldn't re-implement that filter. Search matches title or
 * tags, escaped through the shared PostgREST filter escaper.
 *
 * Text items (quotes / daily prompts, e.g. "Workout Wednesday") are excluded:
 * they're daily-loop content shown on the Today board's day-picks, not
 * browsable Library media. The Library is video / document / image only.
 *
 * Returns the exact `total` for the filter (a `count: "exact"` head count that
 * ignores the range window) alongside the requested page of rows, so the caller
 * can render "N of M" and a Load-more control without a second query. Pass
 * `limit` to page; omit it to fetch the whole (RLS-capped) set as before.
 */
export async function listContentItems(
  supabase: AnyClient,
  opts: {
    q?: string;
    category?: string;
    filter?: ContentFilter;
    topicId?: string;
    stageKey?: ContentStage;
    limit?: number;
    offset?: number;
  } = {}
): Promise<ContentPage> {
  // Filtering by topic and/or stage needs an INNER join to the relevant
  // assignment table; the nested resource is only in the select so the filter
  // can apply — content_items' own columns (`*`) are what we read back. Both
  // filters pin a SINGLE value (a specific topic_id / a specific stage), so the
  // inner join matches at most one child row per item and can't duplicate the
  // parent — no distinct needed, same as the topic-only path always has.
  const embeds: string[] = [];
  if (opts.topicId) embeds.push("content_item_topics!inner(topic_id)");
  if (opts.stageKey) embeds.push("content_item_stages!inner(stage)");
  const select = embeds.length ? `*, ${embeds.join(", ")}` : "*";
  let query = supabase
    .from("content_items")
    .select(select, { count: "exact" })
    .eq("is_published", true)
    .neq("type", "text")
    .order("created_at", { ascending: false });

  if (opts.topicId) {
    query = query.eq("content_item_topics.topic_id", opts.topicId);
  }
  if (opts.stageKey) {
    query = query.eq("content_item_stages.stage", opts.stageKey);
  }
  if (opts.category) {
    query = query.eq("category", opts.category);
  }
  if (opts.filter === "short") {
    // A positive duration (nulls are excluded by `.gt`) at or under the cap.
    query = query.gt("duration_seconds", 0).lte("duration_seconds", SHORT_MAX_SECONDS);
  } else if (opts.filter === "reads") {
    query = query.eq("type", "document");
  }
  if (opts.q) {
    const escaped = escapeFilterValue(opts.q);
    query = query.or(`title.ilike."%${escaped}%",tags.cs.{"${escaped}"}`);
  }
  if (typeof opts.limit === "number") {
    const offset = opts.offset ?? 0;
    query = query.range(offset, offset + opts.limit - 1);
  }

  const { data, count } = await query;
  return { items: (data as ContentItem[] | null) ?? [], total: count ?? 0 };
}

/** One "Browse by category" carousel: a category's first items plus its exact
 *  total, for the "See all N" link to the category-filtered grid. */
export type CategoryShelf = { category: VideoCategory; items: ContentItem[]; total: number };

/**
 * The per-category carousels for the Library's browse view. For each requested
 * category (kept in the given order), fetch its first `maxItems` items plus the
 * exact total, reusing the same RLS-scoped list+count path as search / category /
 * filter. Categories with no visible content are dropped, so a shelf never renders
 * empty.
 */
export async function listCategoryShelves(
  supabase: AnyClient,
  categories: VideoCategory[],
  opts: { maxItems?: number } = {}
): Promise<CategoryShelf[]> {
  const maxItems = opts.maxItems ?? 12;
  const shelves = await Promise.all(
    categories.map(async (category) => {
      const { items, total } = await listContentItems(supabase, { category, limit: maxItems });
      return { category, items, total };
    })
  );
  return shelves.filter((s) => s.items.length > 0);
}

/** One Library "Series" shelf: a published challenge and its content items in
 *  challenge-day order (days without visible content dropped). */
export type LibrarySeries = { challenge: Challenge; items: ContentItem[] };

/**
 * The Series shelves for the Library. A "series" is a published challenge whose
 * `challenge_days` already impose an order; we surface each as a shelf of its
 * content items (day_index order, days with no member-visible content skipped).
 * Both the challenge rows and the embedded content are RLS-scoped to the caller.
 * Capped so a library with many challenges doesn't fetch every day of each.
 */
export async function listLibrarySeries(
  supabase: AnyClient,
  opts: { maxSeries?: number; maxItems?: number } = {}
): Promise<LibrarySeries[]> {
  const maxSeries = opts.maxSeries ?? 3;
  const maxItems = opts.maxItems ?? 12;

  const challenges = (await listPublishedChallenges(supabase)).slice(0, maxSeries);
  const shelves = await Promise.all(
    challenges.map(async (challenge) => {
      const days = await getChallengeDays(supabase, challenge.id);
      const items = days
        .map((d) => d.content)
        .filter((c): c is ContentItem => c != null)
        .slice(0, maxItems);
      return { challenge, items };
    })
  );

  return shelves.filter((s) => s.items.length > 0);
}

/**
 * The Library's "Picked for you" hero carousel bank — the watchable videos that
 * lead the browse view ("Four minutes that change the afternoon"). Videos only
 * (the carousel is a watch experience), published + channel-visible via RLS,
 * newest first, capped small.
 *
 * This is a deliberately simple, swappable source: it's a derived highlight for
 * now, and an editorial / "where you are" stage-driven curation can replace the
 * body of this one function later without the carousel component changing.
 */
export async function listPickedForYou(supabase: AnyClient, opts: { limit?: number } = {}): Promise<ContentItem[]> {
  const limit = opts.limit ?? 8;
  const { data } = await supabase
    .from("content_items")
    .select("*")
    .eq("is_published", true)
    .eq("type", "video")
    .order("created_at", { ascending: false })
    .limit(limit);
  return (data as ContentItem[] | null) ?? [];
}

/** A single item for the watch/read page. RLS applies as for the list. */
export async function getContentItem(supabase: AnyClient, id: string): Promise<ContentItem | null> {
  const { data } = await supabase.from("content_items").select("*").eq("id", id).maybeSingle();
  return (data as ContentItem | null) ?? null;
}

/**
 * Published items tagged for a specific ISO weekday (1 = Mon … 7 = Sun) --
 * the bank the day-of-week carousel rotates through. Channel visibility is
 * again enforced by RLS.
 */
export async function getDayContent(supabase: AnyClient, isoWeekday: number): Promise<ContentItem[]> {
  const { data } = await supabase
    .from("content_items")
    .select("*")
    .eq("is_published", true)
    .eq("day_of_week", isoWeekday)
    .order("created_at", { ascending: false });
  return (data as ContentItem[] | null) ?? [];
}

/**
 * The Workout Wednesday bank for one mode -- the published physical-fitness
 * videos classified for `setting` (home or gym), newest first. This replaces the
 * retired bespoke workout_weeks bank: it draws on content that actually exists
 * in the Training library, so the check-in shows real workouts (or a graceful
 * "nothing tagged yet" state) instead of the old "isn't loaded yet" dead end.
 * Channel visibility is enforced by the content_items RLS policy, as elsewhere.
 */
export async function listWorkoutVideos(supabase: AnyClient, setting: WorkoutSetting): Promise<ContentItem[]> {
  const { data } = await supabase
    .from("content_items")
    .select("*")
    .eq("is_published", true)
    .eq("type", "video")
    .eq("category", "physical_fitness")
    .eq("workout_setting", setting)
    .order("created_at", { ascending: false });
  return (data as ContentItem[] | null) ?? [];
}

/**
 * Everything for the Super Admin Studio, including unpublished drafts. Only
 * an ntitt_admin session sees drafts (the "ntitt admins read all content" RLS
 * policy); a non-admin caller would get published rows only, so this is safe
 * to call after requireNtittAdmin().
 */
export async function listAllContentForAdmin(supabase: AnyClient): Promise<ContentItem[]> {
  const { data } = await supabase
    .from("content_items")
    .select("*")
    .order("created_at", { ascending: false });
  return (data as ContentItem[] | null) ?? [];
}
