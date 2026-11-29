import type { VideoCategory } from "@/types/database";

/**
 * Pure mapping from a chosen Vimeo video to a `content_items` insert row, so the
 * shape (and the title/summary limits that mirror ContentInputSchema) are
 * unit-testable without a DB. The server action (lib/actions/vimeoImport.ts)
 * layers auth + dedupe + the insert on top.
 *
 * Imported videos are DRAFTS (is_published:false), NTITT-wide (no channel
 * placements), day-agnostic and untagged — the operator organises, tags, day-
 * assigns and publishes them afterwards with the existing Brain tools. Only the
 * facts Vimeo actually gives us are filled: title, summary, duration, thumbnail
 * and the private play hash.
 */

export interface VimeoImportSelection {
  id: string;
  name: string;
  description: string | null;
  durationSeconds: number | null;
  thumbnailUrl: string | null;
  hash: string | null;
}

export interface VimeoInsertRow {
  type: "video";
  title: string;
  summary: string | null;
  category: VideoCategory;
  day_of_week: null;
  vimeo_id: string;
  vimeo_hash: string | null;
  asset_path: null;
  external_url: null;
  thumbnail_url: string | null;
  tags: string[];
  duration_seconds: number | null;
  is_published: boolean;
  folder_id: string | null;
  scheduled_for: null;
  /** Authoring ntitt_admin; null for rows created by the automated sync (no session user). */
  created_by: string | null;
}

export const VIMEO_TITLE_MAX = 200; // mirrors ContentInputSchema.title
const SUMMARY_MAX = 1000; // mirrors ContentInputSchema.summary
const TAG_MAX = 40; // mirrors the tag hygiene in lib/ai/contentTags

/**
 * The content_items title we derive from a Vimeo video's `name`: trimmed, with a
 * stable fallback for an empty name, bounded to the column limit. The single
 * source of truth for this mapping so the importer and the auto-refresh
 * (lib/vimeo/metadataPlan.ts) agree byte-for-byte — the refresh compares a row's
 * live title against the last synced name to tell a curated title from an
 * un-curated one, so both paths MUST normalise identically.
 */
export function normalizeVimeoTitle(name: string | null | undefined): string {
  const trimmed = name?.trim() ?? "";
  return (trimmed !== "" ? trimmed : "Untitled Vimeo video").slice(0, VIMEO_TITLE_MAX);
}

/**
 * Build one content_items row from a Vimeo video.
 *
 * `isPublished` and `tags` default to the manual-picker behaviour (draft,
 * untagged) so the existing importer is unchanged; the auto-sync passes
 * `isPublished: true` (go live immediately) and the AI-proposed tags.
 */
export function buildVimeoInsertRow(
  video: VimeoImportSelection,
  opts: {
    category: VideoCategory;
    folderId: string | null;
    createdBy: string | null;
    isPublished?: boolean;
    tags?: string[];
  }
): VimeoInsertRow {
  const title = normalizeVimeoTitle(video.name);
  const desc = video.description?.trim() ?? "";
  const summary = desc !== "" ? desc.slice(0, SUMMARY_MAX) : null;

  // Same tag hygiene as the AI tagger: trimmed, lowercased, de-hashed, unique,
  // bounded — defensive because tags can arrive from the model.
  const tags = Array.from(
    new Set(
      (opts.tags ?? [])
        .filter((t): t is string => typeof t === "string")
        .map((t) => t.trim().toLowerCase().replace(/^#/, ""))
        .filter((t) => t.length > 0 && t.length <= TAG_MAX)
    )
  ).slice(0, 6);

  return {
    type: "video",
    title,
    summary,
    category: opts.category,
    day_of_week: null,
    vimeo_id: video.id,
    vimeo_hash: video.hash,
    asset_path: null,
    external_url: null,
    thumbnail_url: video.thumbnailUrl,
    tags,
    duration_seconds: video.durationSeconds,
    is_published: opts.isPublished ?? false,
    folder_id: opts.folderId,
    scheduled_for: null,
    created_by: opts.createdBy,
  };
}
