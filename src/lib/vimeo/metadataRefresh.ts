import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isVimeoConfigured, listVimeoVideos } from "@/lib/vimeo/client";
import type { VimeoVideoRef } from "@/lib/vimeo/parse";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import {
  hasVimeoMetadataChange,
  planVimeoMetadataPatch,
  type VimeoMetadataPatch,
  type VimeoMetadataRow,
} from "@/lib/vimeo/metadataPlan";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- accept either the session or service-role client
type AnyClient = SupabaseClient<any, any>;

const PER_PAGE = 100; // Vimeo's max page size — fewest round-trips per scan.
const MAX_PAGES = 30; // hard bound on the scan (≤3000 videos), matches the import/reconcile engines.
// Hard cap on row UPDATES per run. In steady state ~0 rows drift; on the first
// run every row is baselined (vimeo_synced_name), so a large catalogue drains
// over successive runs (`more: true`), deterministic because rows are id-ordered.
const UPDATE_LIMIT = 200;

type MetaRow = VimeoMetadataRow & { id: string; vimeo_id: string | null };

export type VimeoMetadataRefreshOutcome =
  | { status: "not_configured" }
  | { status: "skipped"; reason: "scan_failed" }
  | { status: "error"; message: string }
  | { status: "success"; updated: number; failed: number; more: boolean };

/**
 * Keep the stored metadata of videos still present on Vimeo in step with Vimeo:
 * thumbnail, duration and play-hash always; the operator-facing title only while
 * it hasn't been curated on the platform (see lib/vimeo/metadataPlan.ts for the
 * exact rules — summary is deliberately never touched).
 *
 * Reuses the same newest-first account scan as the import/reconcile engines
 * (one list call per 100 videos), so a changed thumbnail or a Vimeo rename is
 * picked up with no per-video fetches. Fail-safe: a scan error at any page
 * aborts without writing anything. Bounded to UPDATE_LIMIT row updates per run,
 * reporting `more: true` when rows remain. No-op when Vimeo isn't connected.
 *
 * Covers every video row (drafts included) so a draft is already current when
 * it's published; a row whose video is GONE from Vimeo simply isn't in the scan
 * and is left to the reconcile pass (lib/vimeo/reconcile.ts) to unpublish.
 */
export async function refreshVimeoMetadata(
  supabase: AnyClient,
  opts: { limit?: number } = {}
): Promise<VimeoMetadataRefreshOutcome> {
  if (!isVimeoConfigured()) return { status: "not_configured" };
  const updateLimit = opts.limit ?? UPDATE_LIMIT;

  // 1. Scan the account → every present video's current metadata, keyed by id.
  //    (Unlike reconcile, this keeps un-embeddable/transcoding videos too — their
  //    metadata is still worth syncing.) A scan error aborts without writing.
  const present = new Map<string, VimeoVideoRef>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const res = await listVimeoVideos({ page, perPage: PER_PAGE });
    if (!res.ok) return { status: "skipped", reason: "scan_failed" };
    for (const v of res.data.videos) present.set(v.id, v);
    if (!res.data.hasNext) break; // scanned the whole account
  }
  if (present.size === 0) return { status: "success", updated: 0, failed: 0, more: false };

  // 2. Every video row (paged — never a truncated 1000-row read), id-ordered so
  //    the per-run cap drains deterministically.
  const rows = await fetchAllRows<MetaRow>((from, to) =>
    supabase
      .from("content_items")
      .select("id, vimeo_id, title, thumbnail_url, duration_seconds, vimeo_hash, vimeo_synced_name")
      .eq("type", "video")
      .order("id", { ascending: true })
      .range(from, to)
  );

  // 3. Diff each row against its Vimeo video; collect only the ones that changed.
  const pending: { id: string; patch: VimeoMetadataPatch }[] = [];
  for (const row of rows) {
    if (!row.vimeo_id) continue;
    const video = present.get(row.vimeo_id);
    if (!video) continue; // gone from Vimeo → reconcile's job, not this pass's
    const patch = planVimeoMetadataPatch(row, video);
    if (hasVimeoMetadataChange(patch)) pending.push({ id: row.id, patch });
    if (pending.length >= updateLimit) break;
  }

  const more = pending.length >= updateLimit;
  if (pending.length === 0) return { status: "success", updated: 0, failed: 0, more: false };

  // 4. Apply (per-row — each patch differs). A single row's failure is counted,
  //    not fatal, so one bad row can't block the rest.
  let updated = 0;
  let failed = 0;
  for (const { id, patch } of pending) {
    const { error } = await supabase.from("content_items").update(patch).eq("id", id);
    if (error) failed++;
    else updated++;
  }

  return { status: "success", updated, failed, more };
}
