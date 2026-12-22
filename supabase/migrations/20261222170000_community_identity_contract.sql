-- ============================================================================
-- Security Wave 3, part two ("contract"): anonymous community authors stop
-- being traceable, and community photos stop being member-readable.
-- Findings H3 (High) and M6 (Medium).
-- ============================================================================
-- H3: a member could read community_posts.user_id / identity_override /
-- image_url, community_comments.user_id and community_likes.user_id over
-- PostgREST, so the author of an ANONYMOUS post (and everyone who liked it) was
-- one request away. M6: the "authenticated users read community images" storage
-- policy let any member list and download every community photo, including
-- other companies' company-only posts and removed posts.
--
-- Part one (#347, code only) moved every read that needs those columns or the
-- bucket to the service role, keyed on ids the member's own RLS-scoped session
-- returned, and signs photos server-side only for posts that session can see.
-- This migration takes the member access away.
--
-- What members keep (authenticated role):
--   community_posts    SELECT on the non-identifying columns only -- exactly
--                      MEMBER_POST_COLUMNS in src/lib/community/queries.ts.
--   community_comments SELECT on MEMBER_COMMENT_COLUMNS only.
--   community_likes    SELECT on id, post_id, created_at, and only their OWN
--                      likes (RLS) -- enough to unlike by id.
--   INSERT / UPDATE / DELETE grants and policies are unchanged: posting,
--   commenting, liking, unliking, reporting and admin moderation still go
--   through the member's session and RLS.
-- Never member-readable: user_id, identity_override, image_url, and the
-- moderation columns removed_by / removed_at / removal_reason.
--
-- Notes on Postgres semantics this relies on:
--   * REVOKE of a table-level privilege also removes it from every column, so
--     after the revoke only the column grants below remain.
--   * Columns referenced only inside an RLS policy expression of the table
--     itself (e.g. user_id = auth.uid()) need no column privilege. Tables that
--     a policy sub-query reads are permission-checked as the caller: the
--     comment INSERT policy reads community_posts (id, scope, company_id),
--     all of which stay granted.
--   * A column-level grant is enough for count(*) / head-only counts.
-- ============================================================================

-- ---- 1. community_posts ----------------------------------------------------
revoke select on public.community_posts from anon, authenticated;
grant select (id, company_id, scope, board, body, is_removed, created_at, shared_badge_key)
  on public.community_posts to authenticated;

-- ---- 2. community_comments -------------------------------------------------
revoke select on public.community_comments from anon, authenticated;
grant select (id, post_id, parent_comment_id, scope, company_id, body, is_removed, created_at)
  on public.community_comments to authenticated;

-- ---- 3. community_likes: own rows only, no user_id -------------------------
-- Like counts and "liked by me" are computed server-side (service role). A
-- member's session only needs to find and delete its own like, by id. anon
-- had table-level SELECT here too (RLS blocked the rows); it goes as well.
revoke select on public.community_likes from anon, authenticated;
grant select (id, post_id, created_at) on public.community_likes to authenticated;

drop policy if exists "authenticated users read community likes" on public.community_likes;
drop policy if exists "members read their own community likes" on public.community_likes;
create policy "members read their own community likes"
  on public.community_likes for select
  to authenticated
  using (
    user_id = (select auth.uid())
    and (select public.has_full_access())
  );

-- ---- 4. community-images storage: no member access at all -------------------
-- Uploads, signing and deletes all use the service role now (part one). Photos
-- live at posts/{postId}.{ext}; signing is bound to the post the member's
-- session returned. The member policies are therefore dropped:
--   * SELECT (M6): any member could list/download every photo.
--   * INSERT: members could still upload into a {userId}/ folder -- a path that
--     names the author, outside the app's type checks.
--   * DELETE: unused; account deletion and moderation delete with the service
--     role.
drop policy if exists "authenticated users read community images" on storage.objects;
drop policy if exists "users upload community images to their own folder" on storage.objects;
drop policy if exists "users delete their own community images" on storage.objects;
