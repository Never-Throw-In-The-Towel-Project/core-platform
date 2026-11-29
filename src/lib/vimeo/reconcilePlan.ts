/**
 * Pure decision logic for Vimeo reconciliation — no I/O, no `server-only`, so the
 * rules that decide whether a published video should be UNPUBLISHED (because it
 * has been deleted or hidden on Vimeo) are unit-testable in isolation. The
 * server-only engine (./reconcile.ts) does the account scan + per-video fetch and
 * feeds the results through here.
 *
 * The whole point of the reconcile pass: the sync engine is add-only, so once a
 * video is imported, deleting it on Vimeo leaves a published content_items row
 * pointing at a dead embed (the member sees Vimeo's "this video does not exist").
 * These helpers decide — conservatively — which live rows to retire.
 */

// Type-only imports (erased at build time → safe to pull from a `server-only`
// module without loading it; parse.ts is pure anyway).
import type { VimeoResult } from "@/lib/vimeo/client";
import type { VimeoVideoRef } from "@/lib/vimeo/parse";

export type VimeoLivenessVerdict = "retire" | "keep" | "uncertain";

/**
 * Decide a single candidate's fate from its one-off Vimeo fetch.
 *
 *  - `retire`    — definitively broken on the platform: a 404 (the video is gone)
 *                  or it still exists but Vimeo will no longer embed it
 *                  (privacy.embed = "private" → a broken frame on the watch page).
 *  - `uncertain` — any OTHER failure (401/403 auth, 429 rate-limit, 5xx, or a
 *                  network error where status is undefined). We CANNOT tell the
 *                  video is gone, so we never retire on it — a Vimeo blip must
 *                  not dark-out the library.
 *  - `keep`      — the video exists and is embeddable (incl. a still-transcoding
 *                  but embeddable upload — a transient state that will play).
 */
export function vimeoLivenessVerdict(res: VimeoResult<VimeoVideoRef>): VimeoLivenessVerdict {
  if (!res.ok) {
    return res.status === 404 ? "retire" : "uncertain";
  }
  return res.data.embeddable ? "keep" : "retire";
}

/**
 * Which published videos warrant a liveness check: those whose vimeo_id was NOT
 * seen as present-and-playable in the account scan. A row with a null vimeo_id
 * (shouldn't happen for a video, but be defensive) is never a candidate — we'd
 * have no id to verify, and must not retire on absence alone.
 *
 * Being a candidate is NOT a retirement — every candidate is then verified
 * one-by-one by the caller (see vimeoLivenessVerdict); the scan only narrows the
 * set so we don't re-fetch every video in the library each run.
 */
export function vimeoRetireCandidates<T extends { vimeo_id: string | null }>(
  publishedVideos: readonly T[],
  presentPlayable: ReadonlySet<string>
): (T & { vimeo_id: string })[] {
  return publishedVideos.filter(
    (row): row is T & { vimeo_id: string } =>
      typeof row.vimeo_id === "string" && !presentPlayable.has(row.vimeo_id)
  );
}

/**
 * Which sync-retired videos should be AUTO-REPUBLISHED: those whose vimeo_id is
 * back in the present-and-playable set. The symmetric opposite of
 * vimeoRetireCandidates — a set INTERSECTION rather than difference.
 *
 * The caller passes only rows the sync itself retired (is_published = false AND
 * vimeo_retired_at IS NOT NULL), so an operator's draft or hand-pulled video is
 * never a candidate — it isn't in that set to begin with. Membership in
 * presentPlayable already means present + playable + embeddable (from the account
 * scan), so a match is proof the video is watchable again — no extra fetch needed.
 */
export function vimeoRepublishCandidates<T extends { vimeo_id: string | null }>(
  retiredVideos: readonly T[],
  presentPlayable: ReadonlySet<string>
): (T & { vimeo_id: string })[] {
  return retiredVideos.filter(
    (row): row is T & { vimeo_id: string } =>
      typeof row.vimeo_id === "string" && presentPlayable.has(row.vimeo_id)
  );
}
