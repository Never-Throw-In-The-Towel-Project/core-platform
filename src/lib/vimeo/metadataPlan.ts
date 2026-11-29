/**
 * Pure decision logic for the Vimeo metadata refresh — no I/O, no `server-only`,
 * so the rules that decide which stored fields to re-sync from Vimeo (and, above
 * all, WHEN it's safe to touch the operator-facing title) are unit-testable in
 * isolation. The server-only engine (./metadataRefresh.ts) does the scan + the
 * writes and feeds each (row, video) pair through here.
 *
 * What refreshes, and why only these:
 *   - thumbnail_url / duration_seconds / vimeo_hash — objective Vimeo-derived
 *     facts the operator never hand-edits, so they track Vimeo unconditionally
 *     (but we NEVER null a stored value from a response that omits the field —
 *     same rule as backfillVimeoMetadataAction).
 *   - title — operator-curatable, so it's only ever updated while the operator
 *     hasn't curated it (see vimeo_synced_name below). summary is intentionally
 *     NOT refreshed: it's operator prose (enrichVideoFields only ever fills a
 *     blank summary, never overwrites one).
 */
import { normalizeVimeoTitle } from "@/lib/vimeo/importRow";
import type { VimeoVideoRef } from "@/lib/vimeo/parse";

/** The stored fields the refresh reads to compute a diff. */
export interface VimeoMetadataRow {
  title: string;
  thumbnail_url: string | null;
  duration_seconds: number | null;
  vimeo_hash: string | null;
  /** Last Vimeo name the sync applied/baselined; null = never baselined. */
  vimeo_synced_name: string | null;
}

/** A minimal patch of only the fields that actually drifted. */
export interface VimeoMetadataPatch {
  title?: string;
  thumbnail_url?: string;
  duration_seconds?: number;
  vimeo_hash?: string;
  vimeo_synced_name?: string;
}

/** Fields of a VimeoVideoRef the refresh consumes. */
type VimeoMetaSource = Pick<VimeoVideoRef, "name" | "thumbnailUrl" | "durationSeconds" | "hash">;

/**
 * Compute the content_items patch to bring one row in step with its Vimeo video.
 * Returns only changed fields — an empty object means "already in sync, skip".
 */
export function planVimeoMetadataPatch(row: VimeoMetadataRow, video: VimeoMetaSource): VimeoMetadataPatch {
  const patch: VimeoMetadataPatch = {};

  // Objective fields: update when Vimeo gives a non-null value that differs from
  // what's stored. A null/omitted value never clears a good stored one.
  if (video.thumbnailUrl != null && video.thumbnailUrl !== row.thumbnail_url) {
    patch.thumbnail_url = video.thumbnailUrl;
  }
  if (video.durationSeconds != null && video.durationSeconds !== row.duration_seconds) {
    patch.duration_seconds = video.durationSeconds;
  }
  if (video.hash != null && video.hash !== row.vimeo_hash) {
    patch.vimeo_hash = video.hash;
  }

  // Title: only propagate a Vimeo rename while the operator hasn't curated it.
  const vimeoTitle = normalizeVimeoTitle(video.name);
  if (row.vimeo_synced_name == null) {
    // Never baselined (every pre-existing row). Record Vimeo's current name as
    // the baseline so FUTURE renames are detectable, but DON'T touch the title —
    // we can't prove a title that already differs isn't a deliberate curation.
    patch.vimeo_synced_name = vimeoTitle;
  } else if (row.title === row.vimeo_synced_name) {
    // Un-curated (the live title still matches the last synced name): a genuine
    // Vimeo rename flows through to both the title and the baseline.
    if (vimeoTitle !== row.title) {
      patch.title = vimeoTitle;
      patch.vimeo_synced_name = vimeoTitle;
    }
  }
  // else (title ≠ vimeo_synced_name): operator-curated — leave title AND the
  // baseline untouched, forever.

  return patch;
}

/** Did the plan find anything to write? */
export function hasVimeoMetadataChange(patch: VimeoMetadataPatch): boolean {
  return Object.keys(patch).length > 0;
}
