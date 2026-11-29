-- ============================================================================
-- content_items.vimeo_synced_name — let the auto-refresh update a video's title
-- from Vimeo WITHOUT ever clobbering an operator's curated title.
-- ============================================================================
-- The hourly Vimeo sync keeps a live video's thumbnail and duration in step with
-- Vimeo (objective facts an operator never hand-edits). The title is different:
-- an operator can rename a video on the platform to a curated, member-facing
-- title that deliberately differs from its raw Vimeo upload name, and that edit
-- must survive every refresh.
--
-- This column records the last Vimeo name the sync applied/baselined for a video,
-- so the refresh can tell a curated title from an un-curated one:
--
--   * title = vimeo_synced_name  → un-curated: a Vimeo rename propagates to both.
--   * title ≠ vimeo_synced_name  → the operator curated it: the title is left
--                                   untouched for good.
--   * vimeo_synced_name IS NULL  → never baselined (every pre-existing row): the
--                                   refresh sets the baseline to Vimeo's current
--                                   name on first sight and leaves the title as-is.
--
-- Nullable and additive: existing rows are unaffected, the media CHECK
-- (type='video' ⇒ vimeo_id not null) is unchanged, and non-video rows never use
-- it. See src/lib/vimeo/metadataPlan.ts for the exact decision logic.

alter table public.content_items
  add column if not exists vimeo_synced_name text;

comment on column public.content_items.vimeo_synced_name is
  'Last Vimeo video name the auto-refresh applied/baselined for this video. Lets the refresh update the title from Vimeo only while the operator has not curated it (title = vimeo_synced_name). Null = not yet baselined; non-video items never use it.';
