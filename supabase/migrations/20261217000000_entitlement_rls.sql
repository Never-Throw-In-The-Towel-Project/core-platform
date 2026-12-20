-- ============================================================================
-- ENTITLEMENT AT THE DATABASE: the Pro paywall is enforced by RLS, not just UI.
-- ============================================================================
-- Security recon 2026-12-15, finding H1. The B2C/B2B paywall (subscriptions,
-- 20261127000000 / 20261128100000) was enforced ONLY by the (gated) route-group
-- layout. Every member-read policy on the paid library predates subscriptions
-- and grants ANY authenticated user -- and anyone can sign up free, landing as a
-- Freemium NTITT Direct employee -- so with the public anon key plus their own
-- JWT a free account could read the whole Pro catalogue straight from PostgREST
-- and Storage, bypassing the app entirely:
--
--   GET  /rest/v1/content_items?select=title,vimeo_id,vimeo_hash,asset_path
--   POST /storage/v1/object/sign/content-assets/<asset_path>
--
-- (103 published videos with private play hashes were exposed in production.)
--
-- Fix: public.has_full_access() -- the SQL mirror of the app's
-- resolveMemberEntitlement (src/lib/billing/entitlement.ts) -- and every MEMBER
-- read policy on Pro-only shared content, plus the member write policies on the
-- Pro community, now also require it. Admin policies are untouched (ntitt_admin
-- is always full anyway). Freemium surfaces (Settings, Upgrade, Welcome, Events,
-- Get Support, onboarding, the HR workspace) read none of these tables --
-- verified by tracing every reader -- so no Freemium page is affected.
--
-- Pro-only tables gated here (decision D3): content_items, content_videos
-- (legacy), challenges, challenge_days, notices, daily_quotes,
-- podcast_episodes, community_posts / community_comments / community_likes;
-- storage buckets content-assets, notice-media, notice-videos.
-- NOT gated (Freemium or company programme): events, event_bookings, companies,
-- company_step_*, support_requests, the member's own private.* data (D2:
-- Freemium keeps read access to their own past data; writes are gated in the
-- server actions), and content metadata (topics/stages/placements -- ids and
-- labels, not paid material).
--
-- Parity: supabase/tests/entitlement_cases.json is evaluated against BOTH this
-- function (assertions.sql, live as each member) and the TS resolver (vitest).
-- ============================================================================

-- ---- 1. The entitlement function --------------------------------------------
-- SECURITY DEFINER so it can read the caller's own subscription row AND their
-- company's licence (members have no RLS read on company_subscriptions). It
-- takes NO arguments and keys only on auth.uid(), so it can never be pointed at
-- someone else's entitlement. STABLE so the planner may evaluate it once per
-- statement; every policy below calls it as `(select public.has_full_access())`
-- so it runs once per query (an initplan), not once per row.
create or replace function public.has_full_access()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select case
      -- 1. Staff are never gated.
      when p.role = 'ntitt_admin' then true
      -- 2. Partner company: the EMPLOYER's licence decides for every member
      --    (a member's own personal subscription is ignored). Fail closed: no
      --    licence row => not entitled.
      when p.company_id <> '00000000-0000-0000-0000-000000000001'::uuid then exists (
        select 1
        from public.company_subscriptions cs
        where cs.company_id = p.company_id
          and (
            cs.status in ('active', 'trialing', 'comp')
            or (cs.status = 'canceled' and cs.current_period_end > now())
            or cs.grace_until > now()
          )
      )
      -- 3. NTITT Direct (B2C): the member's own subscription / app trial.
      else exists (
        select 1
        from public.subscriptions s
        where s.user_id = p.id
          and (
            s.status = 'active'
            or (s.status = 'trialing' and s.trial_end > now())
            or (s.status = 'canceled' and s.current_period_end > now())
          )
      )
    end
    from public.profiles p
    where p.id = auth.uid()
  ), false);
$$;

comment on function public.has_full_access() is
  'Pro entitlement for the CALLER (auth.uid()). SQL mirror of resolveMemberEntitlement in src/lib/billing/entitlement.ts; both are tested against supabase/tests/entitlement_cases.json. Used by RLS on every Pro-only table/bucket (security recon H1).';

-- Callable only by signed-in members (RLS evaluation) and the service role.
revoke execute on function public.has_full_access() from public, anon;
grant execute on function public.has_full_access() to authenticated, service_role;

-- ---- 2. Library content -------------------------------------------------------
drop policy if exists "authenticated read published visible content" on public.content_items;
create policy "authenticated read published visible content"
  on public.content_items for select
  using (
    auth.role() = 'authenticated'
    and (select public.has_full_access())
    and is_published
    and (
      not exists (
        select 1 from public.content_channel_placements cp
        where cp.content_item_id = content_items.id
      )
      or exists (
        select 1 from public.content_channel_placements cp
        where cp.content_item_id = content_items.id
          and cp.company_id = (select p.company_id from public.profiles p where p.id = auth.uid())
      )
    )
  );

drop policy if exists "authenticated users read content" on public.content_videos;
create policy "authenticated users read content"
  on public.content_videos for select
  using (auth.role() = 'authenticated' and (select public.has_full_access()));

-- ---- 3. Challenges --------------------------------------------------------------
drop policy if exists "authenticated read published challenges" on public.challenges;
create policy "authenticated read published challenges"
  on public.challenges for select
  using (auth.role() = 'authenticated' and (select public.has_full_access()) and is_published);

drop policy if exists "authenticated read days of published challenges" on public.challenge_days;
create policy "authenticated read days of published challenges"
  on public.challenge_days for select
  using (
    auth.role() = 'authenticated'
    and (select public.has_full_access())
    and exists (
      select 1 from public.challenges c
      where c.id = challenge_days.challenge_id and c.is_published
    )
  );

-- ---- 4. Notices, daily quotes, podcast ---------------------------------------
drop policy if exists "authenticated read published notices" on public.notices;
create policy "authenticated read published notices"
  on public.notices for select
  using (auth.role() = 'authenticated' and (select public.has_full_access()) and is_published);

drop policy if exists "authenticated users read daily quotes" on public.daily_quotes;
create policy "authenticated users read daily quotes"
  on public.daily_quotes for select
  using (auth.role() = 'authenticated' and (select public.has_full_access()));

drop policy if exists "authenticated users read podcast episodes" on public.podcast_episodes;
create policy "authenticated users read podcast episodes"
  on public.podcast_episodes for select
  using (auth.role() = 'authenticated' and (select public.has_full_access()));

-- ---- 5. Community (Pro): read AND write ---------------------------------------
-- Scope/company/opt-in rules are reproduced exactly from their latest
-- definitions (20260922000000 reads; 20260731030000 / 20260810010000 writes);
-- the only change is the added entitlement term.
drop policy if exists "read visible community posts" on public.community_posts;
create policy "read visible community posts"
  on public.community_posts for select
  to authenticated
  using (
    auth.uid() is not null
    and (select public.has_full_access())
    and not is_removed
    and (
      scope = 'global'
      or (
        scope = 'company'
        and company_id = (select p.company_id from public.profiles p where p.id = auth.uid())
      )
    )
  );

drop policy if exists "read visible community comments" on public.community_comments;
create policy "read visible community comments"
  on public.community_comments for select
  to authenticated
  using (
    auth.uid() is not null
    and (select public.has_full_access())
    and not is_removed
    and (
      scope = 'global'
      or (
        scope = 'company'
        and company_id = (select p.company_id from public.profiles p where p.id = auth.uid())
      )
    )
  );

drop policy if exists "authenticated users read community likes" on public.community_likes;
create policy "authenticated users read community likes"
  on public.community_likes for select
  using (auth.role() = 'authenticated' and (select public.has_full_access()));

drop policy if exists "users create their own community posts" on public.community_posts;
create policy "users create their own community posts"
  on public.community_posts for insert
  with check (
    auth.uid() = user_id
    and (select public.has_full_access())
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and p.company_id = community_posts.company_id
        and p.community_opt_in = true
    )
  );

drop policy if exists "users create their own community comments" on public.community_comments;
create policy "users create their own community comments"
  on public.community_comments for insert
  with check (
    auth.uid() = user_id
    and (select public.has_full_access())
    and exists (
      select 1 from public.profiles p
      where p.id = auth.uid() and p.community_opt_in = true
    )
    and exists (
      select 1 from public.community_posts pp
      where pp.id = community_comments.post_id
        and pp.scope = community_comments.scope
        and pp.company_id = community_comments.company_id
    )
    and (
      scope = 'global'
      or company_id = (select p.company_id from public.profiles p where p.id = auth.uid())
    )
  );

drop policy if exists "users like posts as themselves" on public.community_likes;
create policy "users like posts as themselves"
  on public.community_likes for insert
  with check (auth.uid() = user_id and (select public.has_full_access()));
-- "users unlike their own like" (DELETE) is deliberately left ungated: removing
-- your own like after a lapse is harmless and keeps the data tidy.

-- ---- 6. Storage: paid library documents/images and notice media ---------------
drop policy if exists "authenticated users read content assets" on storage.objects;
create policy "authenticated users read content assets"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'content-assets'
    and auth.uid() is not null
    and (select public.has_full_access())
  );

drop policy if exists "authenticated users read notice media" on storage.objects;
create policy "authenticated users read notice media"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'notice-media'
    and auth.uid() is not null
    and (select public.has_full_access())
  );

drop policy if exists "authenticated users read notice videos" on storage.objects;
create policy "authenticated users read notice videos"
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'notice-videos'
    and auth.uid() is not null
    and (select public.has_full_access())
  );
