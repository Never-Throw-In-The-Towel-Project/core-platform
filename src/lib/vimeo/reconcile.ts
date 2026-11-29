import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchVimeoVideo, isVimeoConfigured, listVimeoVideos } from "@/lib/vimeo/client";
import { isVimeoPlayable } from "@/lib/vimeo/parse";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import { vimeoLivenessVerdict, vimeoRepublishCandidates, vimeoRetireCandidates } from "@/lib/vimeo/reconcilePlan";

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
  | { status: "success"; retired: number; republished: number; checked: number; more: boolean };

/**
 * The OTHER half of keeping the Library in step with Vimeo. syncVimeoLibrary only
 * ever ADDS; this pass keeps the published set honest in both directions:
 *
 *   - RETIRE: a published video that's been deleted or hidden on Vimeo is
 *     unpublished (NOT deleted — the row, its tags and members' progress are
 *     kept) and stamped with vimeo_retired_at, so a dead Vimeo embed stops
 *     showing a broken player to members.
 *   - REPUBLISH: a video the sync previously retired that is back and playable
 *     on Vimeo is automatically re-published (and the stamp cleared). Only ever
 *     rows the sync itself retired (is_published = false AND vimeo_retired_at IS
 *     NOT NULL) — an operator's draft or hand-pulled video is never resurrected,
 *     because any operator publish/unpublish clears the stamp.
 *
 * Deliberately conservative on retirement — it unpublishes a video ONLY on a
 * definitive signal (Vimeo 404 "gone", or embedding turned fully off), and has
 * fail-safes so a Vimeo outage can never dark-out the catalogue:
 *   1. A scan error at ANY page aborts the whole run (status "skipped") — we
 *      never retire on a partial/failed read of the account.
 *   2. If the scan returns ZERO videos while the library has published ones (an
 *      empty 200 — the classic auth/API-failure shape), the run is skipped.
 *   3. Each retire candidate is re-verified one-by-one; only a 404 (or
 *      present-but-un-embeddable) retires it — any uncertain error leaves it be.
 * Auto-republish needs no fetch: membership in the present-and-playable scan set
 * is itself proof the video is watchable again.
 *
 * Bounded: at most VERIFY_LIMIT per-video checks per run, reporting `more: true`
 * when retire candidates remain. Shares the caller's Supabase client (service
 * role for the cron). No-op when Vimeo isn't connected.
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
  // "every video was deleted". Don't verify, retire or republish anything.
  if (!seenAny && published.length > 0) return { status: "skipped", reason: "empty_scan" };

  // 3. RETIRE pass. Candidates = published videos NOT seen as present+playable;
  //    verify each one-by-one, and only a definitive verdict retires it (#3).
  const candidates = vimeoRetireCandidates(published, presentPlayable);
  const batch = candidates.slice(0, verifyLimit);
  const more = candidates.length > verifyLimit;
  const toRetire: string[] = [];
  let checked = 0;
  for (const row of batch) {
    const res = await fetchVimeoVideo(row.vimeo_id);
    checked++;
    if (vimeoLivenessVerdict(res) === "retire") toRetire.push(row.id);
  }
  if (toRetire.length > 0) {
    // Unpublish (never delete) and stamp WHEN the sync retired it, so a later
    // return can be auto-republished — and so an operator publish/unpublish,
    // which clears the stamp, is never mistaken for a sync retirement.
    const { error } = await supabase
      .from("content_items")
      .update({ is_published: false, vimeo_retired_at: new Date().toISOString() })
      .in("id", toRetire);
    if (error) return { status: "error", message: error.message };
  }

  // 4. REPUBLISH pass. Load the videos the sync itself retired (and nothing has
  //    touched since) and bring back any that are present + playable again. No
  //    per-video fetch — presentPlayable membership is proof enough.
  const retired = await fetchAllRows<{ id: string; vimeo_id: string | null }>((from, to) =>
    supabase
      .from("content_items")
      .select("id, vimeo_id")
      .eq("type", "video")
      .eq("is_published", false)
      .not("vimeo_retired_at", "is", null)
      .order("id", { ascending: true })
      .range(from, to)
  );
  const toRepublish = vimeoRepublishCandidates(retired, presentPlayable).map((r) => r.id);
  if (toRepublish.length > 0) {
    const { error } = await supabase
      .from("content_items")
      .update({ is_published: true, vimeo_retired_at: null })
      .in("id", toRepublish);
    if (error) return { status: "error", message: error.message };
  }

  return { status: "success", retired: toRetire.length, republished: toRepublish.length, checked, more };
}
