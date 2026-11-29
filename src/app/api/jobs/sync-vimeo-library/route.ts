import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { verifyCronRequest } from "@/lib/auth/cron";
import { syncVimeoLibrary } from "@/lib/vimeo/sync";
import { reconcileVimeoLibrary } from "@/lib/vimeo/reconcile";
import { refreshVimeoMetadata } from "@/lib/vimeo/metadataRefresh";

/**
 * Hourly Vimeo sync — keeps the Library in step with Vimeo in BOTH directions:
 *
 *  - IN  (syncVimeoLibrary): pulls any newly-uploaded videos into the platform,
 *    AI-categorises them and publishes them live — the "constantly and
 *    automatically feeding new uploads into the Brain and Library" behaviour the
 *    operator asked for. Runs the SAME engine as the Brain's "Sync entire
 *    library" button (lib/vimeo/sync.ts), so manual and automatic can't drift.
 *
 *  - OUT (reconcileVimeoLibrary): unpublishes any live video that's been deleted
 *    or hidden on Vimeo, so a removed video stops showing a broken "this video
 *    does not exist" player — and auto-republishes one it previously retired if
 *    the video comes back. Unpublish, not delete — the row/tags/progress are
 *    kept; conservative + fail-safe (a failed or empty account scan changes
 *    nothing). See lib/vimeo/reconcile.ts.
 *
 *  - REFRESH (refreshVimeoMetadata): keeps a still-present video's thumbnail,
 *    duration and play-hash in step with Vimeo, and its title too while the
 *    operator hasn't curated it on the platform. See lib/vimeo/metadataRefresh.ts.
 *
 * Idempotent (dedup by vimeo_id — a re-run only ever adds what's genuinely new)
 * and bounded (imports at most a batch per tick; a large backlog drains over
 * successive hours, or instantly via the button). Authenticated by the same
 * CRON_SECRET bearer as every other job; uses the service role so RLS doesn't
 * hide rows. Degrades to a no-op when Vimeo isn't connected — never an error.
 */
export const dynamic = "force-dynamic";

// Per-tick cap. New uploads are few, so this is plenty for the steady state; a
// big first-time backlog is better drained with the Brain button (which loops).
const CRON_LIMIT = 25;

export async function GET(request: NextRequest) {
  if (!(await verifyCronRequest(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const supabase = createAdminClient();
  const result = await syncVimeoLibrary(supabase, {
    publish: true,
    limit: CRON_LIMIT,
    createdBy: null, // no session user for an automated run; created_by is nullable
  });

  if (result.status === "not_configured") {
    // Vimeo is optional — a deployment without a token just skips this job.
    return NextResponse.json({ ok: true, skipped: "not_configured" });
  }
  if (result.status === "error") {
    console.error("[cron:sync-vimeo-library] sync failed", result.message);
    return NextResponse.json({ ok: false, error: "sync_failed" }, { status: 500 });
  }

  if (result.imported > 0) {
    console.log(
      `[cron:sync-vimeo-library] imported ${result.imported} new video(s)` +
        (result.more ? " (more remain — next tick continues)" : "")
    );
  }

  // Reconcile the other direction: retire any published video that's gone from
  // Vimeo (deleted / embedding turned off). Independent of the import above; its
  // own fail-safes mean a failed or empty account scan unpublishes nothing.
  const reconciled = await reconcileVimeoLibrary(supabase);
  let retired = 0;
  let republished = 0;
  if (reconciled.status === "error") {
    console.error("[cron:sync-vimeo-library] reconcile failed", reconciled.message);
  } else if (reconciled.status === "skipped") {
    console.warn(`[cron:sync-vimeo-library] reconcile skipped (${reconciled.reason})`);
  } else if (reconciled.status === "success") {
    retired = reconciled.retired;
    republished = reconciled.republished;
    if (retired > 0) {
      console.log(
        `[cron:sync-vimeo-library] retired ${retired} unavailable video(s)` +
          (reconciled.more ? " (more to check — next tick continues)" : "")
      );
    }
    if (republished > 0) {
      console.log(`[cron:sync-vimeo-library] auto-republished ${republished} returned video(s)`);
    }
  }

  // Refresh the metadata of videos still present on Vimeo (thumbnail, duration,
  // play-hash always; title only while the operator hasn't curated it). Shares
  // the same account scan shape; fail-safe (a failed scan writes nothing).
  const refreshed = await refreshVimeoMetadata(supabase);
  let updated = 0;
  if (refreshed.status === "error") {
    console.error("[cron:sync-vimeo-library] metadata refresh failed", refreshed.message);
  } else if (refreshed.status === "skipped") {
    console.warn(`[cron:sync-vimeo-library] metadata refresh skipped (${refreshed.reason})`);
  } else if (refreshed.status === "success") {
    updated = refreshed.updated;
    if (updated > 0 || refreshed.failed > 0) {
      console.log(
        `[cron:sync-vimeo-library] refreshed ${updated} video(s)` +
          (refreshed.failed > 0 ? `, ${refreshed.failed} failed` : "") +
          (refreshed.more ? " (more to refresh — next tick continues)" : "")
      );
    }
  }

  return NextResponse.json({ ok: true, imported: result.imported, more: result.more, retired, republished, updated });
}
