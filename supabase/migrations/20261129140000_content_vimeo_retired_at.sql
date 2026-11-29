-- ============================================================================
-- content_items.vimeo_retired_at — let the sync AUTO-REPUBLISH a video it took
-- down, without ever resurrecting one the operator deliberately unpublished.
-- ============================================================================
-- The reconcile pass unpublishes a video when it goes missing/un-embeddable on
-- Vimeo (lib/vimeo/reconcile.ts). If that video later returns, we want it to
-- come back on the Library automatically — but ONLY if the sync is what took it
-- down. A draft, or a video an operator pulled by hand, must stay down.
--
-- This column is the marker that tells the two apart:
--
--   * reconcile sets it (= now()) when IT unpublishes a video.
--   * every OTHER publish-state write — any operator publish/unpublish, the
--     scheduled-publish cron, and the sync's own auto-republish — clears it back
--     to null.
--
-- So the invariant is simply: `vimeo_retired_at IS NOT NULL` ⇔ "currently
-- unpublished, the sync did it, and nothing has touched the publish state since."
-- Auto-republish acts on exactly that set (is_published = false AND
-- vimeo_retired_at IS NOT NULL) whose video is present + playable again.
--
-- Nullable and additive: existing rows are unaffected (null = not sync-retired),
-- the media CHECK is unchanged, and non-video rows never use it.

alter table public.content_items
  add column if not exists vimeo_retired_at timestamptz;

comment on column public.content_items.vimeo_retired_at is
  'When the Vimeo sync unpublished this video because it went missing/un-embeddable on Vimeo. Non-null ⇔ sync-retired and untouched since; any operator publish/unpublish (and auto-republish) clears it. Drives auto-republish when the video returns. Null for operator drafts and non-video items.';
