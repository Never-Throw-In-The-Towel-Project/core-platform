import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchVimeoVideo, isVimeoConfigured, listVimeoVideos } from "@/lib/vimeo/client";
import { isVimeoPlayable } from "@/lib/vimeo/parse";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import { vimeoLivenessVerdict, vimeoRetireCandidates } from "@/lib/vimeo/reconcilePlan";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- accept either the session or service-role client
type AnyClient = SupabaseClient<any, any>;

const PER_PAGE = 100; // Vimeo's max page size — fewest round-trips per scan.
const MAX_PAGES = 30; // hard bound on the scan (≤3000 videos), matches the import engine.
// Hard cap on per-video existence checks per run — bounds outbound Vimeo calls
// even in a pathological state. In steady state there are ~0 candidates.
const VERIFY_LIMIT = 50;

export type VimeoReconcileOutcome =
  | { status: "not_configured" }
  | { status: "skipped"; reason: "scan_failed" | "empty_scan" }
  | { status: "error"; message: string }
  | { status: "success"; retired: number; checked: number; more: boolean };

/**
 * The OTHER half of keeping the Library in step with Vimeo. syncVimeoLibrary only
 * ever ADDS; this pass retires what's gone: a published video that's been deleted
 * or hidden on Vimeo is unpublished (NOT deleted — the row, its tags and members'
 * progress are kept, so it can be re-published if the video ever returns), so a
 * dead Vimeo embed stops showing a broken player to members.
 *
 * Deliberately conservative — it unpublishes a video ONLY on a definitive signal
 * (Vimeo 404 "gone", or embedding turned fully off), and has two fail-safes so a
 * Vimeo outage can never dark-out the catalogue:
 *   1. A scan error at ANY page aborts the whole run (status "skipped") — we never
 *      retire on a partial/failed read of the account.
 *   2. If the scan returns ZERO videos while the library has published ones (an
 *      empty 200 — the classic auth/API-failure shape), the run is skipped before
 *      any per-video check.
 *   3. Each candidate is re-verified one-by-one with a single-video fetch; only a
 *      404 (or present-but-un-embeddable) retires it — any uncertain error
 *      (auth/rate-limit/5xx/network) leaves the video published.
 *
 * Bounded: at most VERIFY_LIMIT per-video checks per run, reporting `more: true`
 * when candidates remain so the next cron tick continues. Shares the caller's
 * Supabase client (service role for the cron). No-op when Vimeo isn't connected.
 */
export async function reconcileVimeoLibrary(
  supabase: AnyClient,
  opts: { limit?: number } = {}
): Promise<VimeoReconcileOutcome> {
  if (!isVimeoConfigured()) return { status: "not_configured" };
  const verifyLimit = opts.limit ?? VERIFY_LIMIT;

  // 1. Scan the connected account → the set of ids that are present AND would
  //    actually play on the platform (available + embeddable). A scan error at
  //    any page aborts without retiring anything (fail-safe #1).
  const presentPlayable = new Set<string>();
  let seenAny = false;
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await listVimeoVideos({ page, perPage: PER_PAGE });
    if (!res.ok) return { status: "skipped", reason: "scan_failed" };
    for (const v of res.data.videos) {
      seenAny = true;
      if (isVimeoPlayable(v) && v.embeddable) presentPlayable.add(v.id);
    }
    if (!res.data.hasNext) break; // scanned the whole account
  }

  // 2. Every currently-published video (paged — never a truncated 1000-row read).
  const published = await fetchAllRows<{ id: string; vimeo_id: string | null }>((from, to) =>
    supabase
      .from("content_items")
      .select("id, vimeo_id")
      .eq("type", "video")
      .eq("is_published", true)
      .order("id", { ascending: true })
      .range(from, to)
  );

  // Fail-safe #2: the scan found NO videos at all but the library has published
  // ones — almost certainly an auth/API problem (an empty 200), not a real
  // "every video was deleted". Don't verify or retire anything this run.
  if (!seenAny && published.length > 0) return { status: "skipped", reason: "empty_scan" };

  // 3. Candidates = published videos NOT seen as present+playable+embeddable.
  const candidates = vimeoRetireCandidates(published, presentPlayable);
  if (candidates.length === 0) return { status: "success", retired: 0, checked: 0, more: false };

  // 4. Verify each candidate one-by-one against Vimeo; only a definitive verdict
  //    (404 gone, or present-but-embedding-off) retires it (fail-safe #3). Bounded.
  const batch = candidates.slice(0, verifyLimit);
  const more = candidates.length > verifyLimit;
  const toRetire: string[] = [];
  let checked = 0;
  for (const row of batch) {
    const res = await fetchVimeoVideo(row.vimeo_id);
    checked++;
    if (vimeoLivenessVerdict(res) === "retire") toRetire.push(row.id);
  }

  if (toRetire.length === 0) return { status: "success", retired: 0, checked, more };

  // Unpublish (never delete): the row, its tags and members' progress are kept.
  const { error } = await supabase.from("content_items").update({ is_published: false }).in("id", toRetire);
  if (error) return { status: "error", message: error.message };

  return { status: "success", retired: toRetire.length, checked, more };
}
