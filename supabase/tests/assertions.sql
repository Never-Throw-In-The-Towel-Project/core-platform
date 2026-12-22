-- ============================================================================
-- Post-apply assertions for the migration validation harness
-- (validate_migrations.sh). Runs after the stub + every migration + seed have
-- applied. Every check RAISES on violation so `psql -v ON_ERROR_STOP=1` makes
-- the whole run exit non-zero -- this file is a regression guard, not just a
-- report. Notices mark each passing invariant.
--
-- Coverage is the privacy/security boundary the platform depends on: RLS on
-- every table, plus the four hardening/correctness migrations from the
-- 2026-08-10 review (handle_new_user role trust, comment scope binding,
-- companies contact-PII column grants, community report dedup).
-- ============================================================================

-- ---- 1. RLS enabled on every public/private table --------------------------
do $$
declare missing int; total int;
begin
  select count(*) into missing from pg_tables
    where schemaname in ('public','private') and not rowsecurity;
  if missing <> 0 then
    raise exception 'RLS disabled on % public/private table(s)', missing;
  end if;
  select count(*) into total from pg_tables where schemaname in ('public','private');
  if total <> 51 then
    raise exception 'expected 51 public+private tables (30+21), found %', total;
  end if;
  raise notice 'PASS  1  RLS enabled on all % public/private tables', total;
end
$$;

-- ---- 2a. handle_new_user must never trust client role/company (CRITICAL) ---
do $$
declare got_role public.user_role; got_company uuid; got_name text;
begin
  insert into auth.users (id, email, raw_user_meta_data) values (
    '11111111-1111-1111-1111-111111111111', 'attacker@evil.test',
    '{"role":"ntitt_admin","company_id":"00000000-0000-0000-0000-000000000002","display_name":"mallory"}'::jsonb
  );
  select role, company_id, display_name into got_role, got_company, got_name
    from public.profiles where id = '11111111-1111-1111-1111-111111111111';
  if got_role <> 'employee' then
    raise exception 'handle_new_user trusted client-supplied role: got %', got_role;
  end if;
  if got_company <> '00000000-0000-0000-0000-000000000001' then
    raise exception 'handle_new_user trusted client-supplied company_id: got %', got_company;
  end if;
  if got_name <> 'mallory' then
    raise exception 'handle_new_user dropped the display_name: got %', got_name;
  end if;
  raise notice 'PASS  2a handle_new_user ignores client role/company (plain employee in NTITT Direct)';
end
$$;

-- ---- 2b. comment INSERT policy binds scope+company to the parent post -------
do $$
declare wc text;
begin
  select pg_get_expr(polwithcheck, polrelid) into wc
    from pg_policy where polrelid = 'public.community_comments'::regclass and polcmd = 'a';
  if wc is null then raise exception 'no INSERT policy on community_comments'; end if;
  if position('community_posts' in wc) = 0 then
    raise exception 'comment INSERT policy does not reference the parent post: %', wc;
  end if;
  raise notice 'PASS  2b community_comments INSERT policy binds to the parent post';
end
$$;

-- ---- 2c. companies contact-PII columns hidden from anon/authenticated -------
do $$
begin
  if not has_column_privilege('anon','public.companies','name','select') then
    raise exception 'anon lost SELECT on companies.name (branding column)';
  end if;
  if has_column_privilege('anon','public.companies','support_contact_phone','select')
     or has_column_privilege('anon','public.companies','support_contact_email','select') then
    raise exception 'anon can still read companies support_contact PII';
  end if;
  if not has_column_privilege('authenticated','public.companies','logo_url','select') then
    raise exception 'authenticated lost SELECT on companies.logo_url (branding column)';
  end if;
  if has_column_privilege('authenticated','public.companies','support_contact_name','select') then
    raise exception 'authenticated can still read companies.support_contact_name PII';
  end if;
  raise notice 'PASS  2c companies contact-PII columns revoked from anon/authenticated, branding kept';
end
$$;

-- ---- 2c2. profiles privilege columns not writable by the session client -----
-- (20260814100000) role/company_id must never be UPDATE-able by anon/
-- authenticated, or a user self-escalates to ntitt_admin / hops tenants; the
-- self-service columns must stay writable or onboarding/settings break.
do $$
begin
  if has_column_privilege('authenticated','public.profiles','role','update') then
    raise exception 'authenticated can UPDATE profiles.role (privilege escalation)';
  end if;
  if has_column_privilege('authenticated','public.profiles','company_id','update') then
    raise exception 'authenticated can UPDATE profiles.company_id (tenant hop)';
  end if;
  if has_column_privilege('anon','public.profiles','role','update') then
    raise exception 'anon can UPDATE profiles.role';
  end if;
  if not has_column_privilege('authenticated','public.profiles','display_name','update') then
    raise exception 'authenticated lost UPDATE on profiles.display_name (breaks settings/onboarding)';
  end if;
  if not has_column_privilege('authenticated','public.profiles','onboarding_completed','update') then
    raise exception 'authenticated lost UPDATE on profiles.onboarding_completed (breaks onboarding)';
  end if;
  -- The welcome-video "seen" flag the member stamps on their own row (20261112000000).
  if not has_column_privilege('authenticated','public.profiles','welcome_video_seen_at','update') then
    raise exception 'authenticated lost UPDATE on profiles.welcome_video_seen_at (breaks welcome-video dismiss)';
  end if;
  raise notice 'PASS  2c2 profiles role/company_id UPDATE revoked; self-service columns kept';
end
$$;

-- ---- 2d. community_reports dedup: unique(post_id, reporter_user_id) ---------
do $$
declare def text;
begin
  select pg_get_constraintdef(oid) into def from pg_constraint
    where conrelid = 'public.community_reports'::regclass
      and contype = 'u' and conname = 'community_reports_post_reporter_unique';
  if def is null then raise exception 'missing community_reports dedup unique constraint'; end if;
  if def <> 'UNIQUE (post_id, reporter_user_id)' then
    raise exception 'unexpected dedup constraint definition: %', def;
  end if;
  raise notice 'PASS  2d community_reports has %', def;
end
$$;

-- ---- 2e. community_comments threading column (self-referential FK) ----------
do $$
declare has_col boolean; nfk int;
begin
  select exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='community_comments' and column_name='parent_comment_id'
  ) into has_col;
  if not has_col then raise exception 'community_comments.parent_comment_id missing (threading)'; end if;
  select count(*) into nfk from pg_constraint
    where conrelid = 'public.community_comments'::regclass and contype = 'f'
      and confrelid = 'public.community_comments'::regclass;
  if nfk < 1 then raise exception 'community_comments has no self-referential FK for threading'; end if;
  raise notice 'PASS  2e community_comments.parent_comment_id present + self-referential FK';
end
$$;

-- ---- 3. photo-upload storage bucket + policies applied (A4: now private) -----
do $$
declare npol int; is_public boolean;
begin
  select public into is_public from storage.buckets where id = 'community-images';
  if is_public is null then
    raise exception 'community-images bucket missing';
  end if;
  -- A4: the bucket is PRIVATE -- member photos are visible only to signed-in
  -- members via read-time signed URLs, never a permanent public link. The old
  -- assertion required `public = true`; the whole point of A4 is that it isn't.
  if is_public is distinct from false then
    raise exception 'community-images bucket is still public (A4 expects private)';
  end if;
  -- The role-less public read policy must be gone...
  if exists (
    select 1 from pg_policy
    where polrelid = 'storage.objects'::regclass
      and polname = 'community images are publicly readable'
  ) then
    raise exception 'public community-images read policy still present (A4)';
  end if;
  -- M6 (20261222170000): members have NO policy on this bucket at all. The
  -- authenticated read policy A4 added let any member list/download every
  -- photo; uploads, signing and deletes now all use the service role.
  select count(*) into npol from pg_policy
    where polrelid = 'storage.objects'::regclass
      and (coalesce(pg_get_expr(polqual, polrelid), '') like '%community-images%'
           or coalesce(pg_get_expr(polwithcheck, polrelid), '') like '%community-images%');
  if npol <> 0 then
    raise exception 'M6: % member storage.objects policy(ies) still reach community-images', npol;
  end if;
  raise notice 'PASS  3  community-images bucket private, no member storage policy on it (A4, M6)';
end
$$;

-- ---- 4. content spine: ntitt_admin-only writes + content-assets bucket ------
do $$
declare wc text; is_public boolean;
begin
  select pg_get_expr(polwithcheck, polrelid) into wc
    from pg_policy where polrelid = 'public.content_items'::regclass and polcmd = 'a';
  if wc is null then raise exception 'no INSERT policy on content_items'; end if;
  if position('ntitt_admin' in wc) = 0 then
    raise exception 'content_items INSERT policy is not ntitt_admin gated: %', wc;
  end if;
  select public into is_public from storage.buckets where id = 'content-assets';
  if is_public is null then raise exception 'content-assets bucket missing'; end if;
  -- Locked down: the content library's documents/images are PRIVATE, served to
  -- authenticated members via read-time signed URLs, never a permanent public
  -- link. The old assertion required `public = true`; the lockdown reverses it.
  if is_public is distinct from false then
    raise exception 'content-assets bucket is still public (lockdown expects private)';
  end if;
  if exists (
    select 1 from pg_policy where polrelid = 'storage.objects'::regclass
      and polname = 'content assets are publicly readable'
  ) then
    raise exception 'public content-assets read policy still present (lockdown)';
  end if;
  if not exists (
    select 1 from pg_policy where polrelid = 'storage.objects'::regclass
      and polname = 'authenticated users read content assets'
  ) then
    raise exception 'authenticated content-assets read policy missing (lockdown)';
  end if;
  raise notice 'PASS  4  content_items writes ntitt_admin-gated; content-assets bucket private';
end
$$;

-- ---- 4f. Brain folders: ntitt_admin-only + content_items.folder_id (set null) --
do $$
declare sc text; has_col boolean; ondelete char;
begin
  -- Folders are ntitt_admin-only for READS too (internal Brain organiser), so
  -- the SELECT policy must be ntitt_admin-gated -- unlike content_items, which
  -- authenticated members read when published.
  select pg_get_expr(polqual, polrelid) into sc
    from pg_policy where polrelid = 'public.content_folders'::regclass and polcmd = 'r';
  if sc is null then raise exception 'no SELECT policy on content_folders'; end if;
  if position('ntitt_admin' in sc) = 0 then
    raise exception 'content_folders SELECT policy is not ntitt_admin gated: %', sc;
  end if;

  -- content_items.folder_id exists and un-files (SET NULL) on folder delete, so
  -- deleting a folder never deletes content.
  select exists (
    select 1 from information_schema.columns
    where table_schema='public' and table_name='content_items' and column_name='folder_id'
  ) into has_col;
  if not has_col then raise exception 'content_items.folder_id missing (Brain folders)'; end if;
  select confdeltype into ondelete from pg_constraint
    where conrelid = 'public.content_items'::regclass and contype = 'f'
      and confrelid = 'public.content_folders'::regclass;
  if ondelete is distinct from 'n' then
    raise exception 'content_items.folder_id FK is not ON DELETE SET NULL (got %)', ondelete;
  end if;
  raise notice 'PASS  4f content_folders ntitt_admin-only; content_items.folder_id present + ON DELETE SET NULL';
end
$$;

-- ---- 4g. distribution calendar: content_items.scheduled_for (nullable date) --
do $$
declare col_type text; col_nullable text;
begin
  select data_type, is_nullable into col_type, col_nullable
    from information_schema.columns
    where table_schema = 'public' and table_name = 'content_items' and column_name = 'scheduled_for';
  if col_type is null then raise exception 'content_items.scheduled_for missing (distribution calendar)'; end if;
  if col_type <> 'date' then raise exception 'content_items.scheduled_for is % (expected date)', col_type; end if;
  if col_nullable <> 'YES' then raise exception 'content_items.scheduled_for must be nullable'; end if;
  raise notice 'PASS  4g content_items.scheduled_for present, date, nullable';
end
$$;

-- ---- 5. challenges: ntitt_admin-only writes; participation is private -------
do $$
declare wc text; enroll_rls boolean;
begin
  select pg_get_expr(polwithcheck, polrelid) into wc
    from pg_policy where polrelid = 'public.challenges'::regclass and polcmd = 'a';
  if wc is null then raise exception 'no INSERT policy on challenges'; end if;
  if position('ntitt_admin' in wc) = 0 then
    raise exception 'challenges INSERT policy is not ntitt_admin gated: %', wc;
  end if;
  -- Participation tables must live in `private` with RLS on (own-rows boundary).
  select rowsecurity into enroll_rls from pg_tables
    where schemaname = 'private' and tablename = 'challenge_enrollments';
  if enroll_rls is distinct from true then
    raise exception 'challenge_enrollments is not an RLS-protected private table';
  end if;
  raise notice 'PASS  5  challenges writes ntitt_admin-gated; enrollments private + RLS on';
end
$$;

-- ---- 5c. company step challenge: HR-gated writes, invited-clients-only, ------
--         private opt-ins, service-role-only aggregate.
do $$
declare wc text; ndirect int; nwrite int; optin_rls boolean;
begin
  select pg_get_expr(polwithcheck, polrelid) into wc
    from pg_policy where polrelid = 'public.company_step_challenges'::regclass and polcmd = 'a';
  if wc is null then raise exception 'no INSERT policy on company_step_challenges'; end if;
  if position('hr_admin' in wc) = 0 then
    raise exception 'company_step_challenges INSERT policy is not hr_admin gated: %', wc;
  end if;

  -- Invited clients only: a CHECK bars the shared self-signup pool id.
  select count(*) into ndirect from pg_constraint
    where conrelid = 'public.company_step_challenges'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%00000000-0000-0000-0000-000000000001%';
  if ndirect < 1 then
    raise exception 'company_step_challenges has no CHECK barring the shared self-signup pool';
  end if;

  -- The aggregate is service-role-write-only: no insert/update/delete policy.
  select count(*) into nwrite from pg_policy
    where polrelid = 'public.company_step_totals'::regclass and polcmd in ('a','w','d');
  if nwrite <> 0 then
    raise exception 'company_step_totals has % authenticated write policy(ies) -- must be service-role only', nwrite;
  end if;

  -- Opt-ins are a private, RLS-protected own-rows table.
  select rowsecurity into optin_rls from pg_tables
    where schemaname = 'private' and tablename = 'company_step_challenge_optins';
  if optin_rls is distinct from true then
    raise exception 'company_step_challenge_optins is not an RLS-protected private table';
  end if;

  raise notice 'PASS  5c company step challenge: HR-gated writes, invited-clients-only CHECK, aggregate service-role-only, opt-ins private+RLS';
end
$$;

-- ---- 5d. events: ntitt_admin-only writes; anon reads only published GLOBAL; --
--          bookings have NO member insert policy (writes go via the functions).
do $$
declare wc text; anon_read text; nins int;
begin
  -- writes gated to ntitt_admin
  select pg_get_expr(polwithcheck, polrelid) into wc
    from pg_policy where polrelid = 'public.events'::regclass and polcmd = 'a';
  if wc is null then raise exception 'no INSERT policy on events'; end if;
  if position('ntitt_admin' in wc) = 0 then
    raise exception 'events INSERT policy is not ntitt_admin gated: %', wc;
  end if;

  -- the public read policy must be scoped to published AND global (company_id null),
  -- so anon can never be shown a company-scoped or draft event.
  select pg_get_expr(polqual, polrelid) into anon_read
    from pg_policy where polrelid = 'public.events'::regclass
      and polname = 'public read published global events';
  if anon_read is null then raise exception 'missing public events read policy'; end if;
  if position('company_id' in anon_read) = 0 or position('is_published' in anon_read) = 0 then
    raise exception 'public events read policy not scoped to published+global: %', anon_read;
  end if;
  if not has_table_privilege('anon','public.events','select') then
    raise exception 'anon lacks SELECT grant on events (marketing surface)';
  end if;
  if has_table_privilege('anon','public.event_bookings','select') then
    raise exception 'anon can read event_bookings (must be private to members/admin)';
  end if;

  -- event_bookings must have NO INSERT policy at all: every write goes through
  -- book_event()/cancel_my_booking(), so a direct insert can't bypass capacity.
  select count(*) into nins from pg_policy
    where polrelid = 'public.event_bookings'::regclass and polcmd = 'a';
  if nins <> 0 then
    raise exception 'event_bookings has % INSERT policy(ies) -- bookings must only be written via book_event()', nins;
  end if;

  raise notice 'PASS  5d events: ntitt_admin-gated writes, anon reads published-global only, bookings function-only';
end
$$;

-- ============================================================================
-- LIVE RLS test of the comment-scope fix, run as the `authenticated` role with
-- a simulated JWT sub -- what PostgREST sets up per request. Fixtures are
-- created as the bootstrap superuser (which bypasses RLS).
-- ============================================================================
insert into public.companies (id, name, slug) values
  ('aaaaaaaa-0000-0000-0000-000000000001','Company A','company-a'),
  ('bbbbbbbb-0000-0000-0000-000000000002','Company B','company-b');

insert into auth.users (id, email, raw_user_meta_data) values
  ('a0000000-0000-0000-0000-00000000000a','usera@a.test','{"display_name":"usera"}'::jsonb),
  ('b0000000-0000-0000-0000-00000000000b','userb@b.test','{"display_name":"userb"}'::jsonb);
update public.profiles set company_id='aaaaaaaa-0000-0000-0000-000000000001', community_opt_in=true
  where id='a0000000-0000-0000-0000-00000000000a';
update public.profiles set company_id='bbbbbbbb-0000-0000-0000-000000000002', community_opt_in=true
  where id='b0000000-0000-0000-0000-00000000000b';

-- Both fixture companies hold a complimentary licence so their members are
-- entitled (public.has_full_access(), 20261217000000). These community/scope
-- tests exercise scope + tenancy rules, not the paywall; the paywall has its
-- own section (entitlement parity + gating) further down.
insert into public.company_subscriptions (company_id, collection_method, seats, per_head_price_pence, interval, status) values
  ('aaaaaaaa-0000-0000-0000-000000000001','invoice',10,0,'month','comp'),
  ('bbbbbbbb-0000-0000-0000-000000000002','invoice',10,0,'month','comp');

insert into public.community_posts (id, user_id, company_id, scope, body) values
  ('cc000000-0000-0000-0000-0000000000a1','a0000000-0000-0000-0000-00000000000a',
   'aaaaaaaa-0000-0000-0000-000000000001','global','global post');

-- Supabase's project setup grants the authenticated role table privileges on
-- public tables; replicate that so RLS -- not a missing grant -- is the gate.
-- SELECT on community_posts / community_comments is deliberately NOT re-granted
-- table-wide: production keeps only the non-identifying columns (H3,
-- 20261222170000), and a table-wide grant here would mask that. The comment
-- INSERT policy reads community_posts (id, scope, company_id) as the caller, so
-- these live tests also prove those column grants are enough.
grant insert on public.community_comments to authenticated;
grant select on public.profiles to authenticated;

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;

do $$
begin
  -- TEST 1 (must be BLOCKED): mislabel scope=company on a GLOBAL post
  begin
    insert into public.community_comments (post_id, user_id, scope, company_id, body)
    values ('cc000000-0000-0000-0000-0000000000a1','a0000000-0000-0000-0000-00000000000a',
            'company','bbbbbbbb-0000-0000-0000-000000000002','injected company label');
    raise exception 'FAIL comment-scope: mislabeled scope=company was allowed';
  exception when insufficient_privilege then null;
  end;

  -- TEST 2 (must be BLOCKED): scope=global but company_id != parent's
  begin
    insert into public.community_comments (post_id, user_id, scope, company_id, body)
    values ('cc000000-0000-0000-0000-0000000000a1','a0000000-0000-0000-0000-00000000000a',
            'global','bbbbbbbb-0000-0000-0000-000000000002','mismatched company_id');
    raise exception 'FAIL comment-scope: mismatched company_id was allowed';
  exception when insufficient_privilege then null;
  end;

  -- TEST 3 (must be ALLOWED): legit comment matching the parent exactly
  begin
    insert into public.community_comments (post_id, user_id, scope, company_id, body)
    values ('cc000000-0000-0000-0000-0000000000a1','a0000000-0000-0000-0000-00000000000a',
            'global','aaaaaaaa-0000-0000-0000-000000000001','legitimate global reply');
  exception when insufficient_privilege then
    raise exception 'FAIL comment-scope: a legitimate matching comment was blocked';
  end;

  raise notice 'PASS  2b* live RLS: cross-label comment injection blocked, legit comment allowed';
end
$$;

reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---- threading: a reply inherits the parent-POST scope binding --------------
-- Adding parent_comment_id must not open a hole: a reply is still bound to its
-- post's scope/company by the same hardened INSERT policy. A known-id top-level
-- comment (created as the bootstrap superuser) is the reply target.
insert into public.community_comments (id, post_id, user_id, scope, company_id, body) values
  ('dd000000-0000-0000-0000-0000000000c1','cc000000-0000-0000-0000-0000000000a1',
   'a0000000-0000-0000-0000-00000000000a','global','aaaaaaaa-0000-0000-0000-000000000001','parent comment');

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
begin
  -- TEST 1 (must be ALLOWED): a legit reply -- parent set, scope/company match the post
  begin
    insert into public.community_comments (post_id, user_id, scope, company_id, body, parent_comment_id)
    values ('cc000000-0000-0000-0000-0000000000a1','a0000000-0000-0000-0000-00000000000a',
            'global','aaaaaaaa-0000-0000-0000-000000000001','legit reply','dd000000-0000-0000-0000-0000000000c1');
  exception when insufficient_privilege then
    raise exception 'FAIL threading: a legitimate reply was blocked';
  end;

  -- TEST 2 (must be BLOCKED): a reply mislabeling scope=company on the GLOBAL post
  begin
    insert into public.community_comments (post_id, user_id, scope, company_id, body, parent_comment_id)
    values ('cc000000-0000-0000-0000-0000000000a1','a0000000-0000-0000-0000-00000000000a',
            'company','bbbbbbbb-0000-0000-0000-000000000002','sneaky reply','dd000000-0000-0000-0000-0000000000c1');
    raise exception 'FAIL threading: a mislabeled-scope reply was allowed';
  exception when insufficient_privilege then null;
  end;

  raise notice 'PASS  2e* live: replies inherit the parent-post scope binding (legit allowed, mislabeled blocked)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---- dedup constraint fires on a genuine duplicate (behavioral) ------------
do $$
begin
  insert into public.community_reports (post_id, reporter_user_id, reason)
    values ('cc000000-0000-0000-0000-0000000000a1','b0000000-0000-0000-0000-00000000000b','first');
  begin
    insert into public.community_reports (post_id, reporter_user_id, reason)
      values ('cc000000-0000-0000-0000-0000000000a1','b0000000-0000-0000-0000-00000000000b','dup');
    raise exception 'FAIL dedup: a duplicate (post,reporter) report was accepted';
  exception when unique_violation then null;
  end;
  raise notice 'PASS  2d* live: duplicate report raises unique_violation (idempotent no-op precondition)';
end
$$;

-- ============================================================================
-- LIVE RLS test of the content spine: ntitt_admin-only writes + channel
-- placement visibility. Fixtures created as the bootstrap superuser (which
-- bypasses RLS); reuses Company A / usera from the community fixtures above.
-- ============================================================================
insert into auth.users (id, email, raw_user_meta_data) values
  ('ee000000-0000-0000-0000-0000000000ad','admin@ntitt.test','{"display_name":"admin"}'::jsonb);
update public.profiles set role='ntitt_admin', company_id='aaaaaaaa-0000-0000-0000-000000000001'
  where id='ee000000-0000-0000-0000-0000000000ad';

-- One global published item (no placement) and one placed only on Company B.
insert into public.content_items (id, type, title, category, vimeo_id, is_published) values
  ('ef000000-0000-0000-0000-0000000000f1','video','Global item','mental_fitness','vimeo-global',true),
  ('ef000000-0000-0000-0000-0000000000f2','video','Company B item','mental_fitness','vimeo-b',true);
insert into public.content_channel_placements (content_item_id, company_id) values
  ('ef000000-0000-0000-0000-0000000000f2','bbbbbbbb-0000-0000-0000-000000000002');

-- Replicate Supabase's default public-schema grants so RLS -- not a missing
-- grant -- is the gate (same as the community block above).
grant select, insert on public.content_items to authenticated;
grant select, insert on public.content_channel_placements to authenticated;

-- ---- as usera (Company A, NOT an admin) ----
-- Set both JWT claims PostgREST provides per request: `sub` (feeds auth.uid())
-- and `role` (feeds auth.role(), which the content read policy checks).
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare visible int;
begin
  -- TEST 1 (must be BLOCKED): a non-admin cannot insert content
  begin
    insert into public.content_items (type, title, category, vimeo_id, is_published)
    values ('video','sneaky','mental_fitness','x',true);
    raise exception 'FAIL content-write: a non-admin was allowed to insert content';
  exception when insufficient_privilege then null;
  end;

  -- TEST 2 (must be VISIBLE): a global published item
  select count(*) into visible from public.content_items
    where id = 'ef000000-0000-0000-0000-0000000000f1';
  if visible <> 1 then raise exception 'FAIL content-read: global published item not visible to a member'; end if;

  -- TEST 3 (must be HIDDEN): an item placed only on Company B, seen by Company A
  select count(*) into visible from public.content_items
    where id = 'ef000000-0000-0000-0000-0000000000f2';
  if visible <> 0 then raise exception 'FAIL content-read: a Company-B-placed item leaked to Company A'; end if;

  raise notice 'PASS  4a* live: non-admin insert blocked; channel placement scopes visibility';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- as the ntitt_admin: the write must succeed ----
select set_config('request.jwt.claim.sub', 'ee000000-0000-0000-0000-0000000000ad', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  begin
    insert into public.content_items (type, title, category, vimeo_id, is_published, created_by)
    values ('video','admin upload','mental_fitness','vimeo-admin',true,'ee000000-0000-0000-0000-0000000000ad');
  exception when insufficient_privilege then
    raise exception 'FAIL content-write: an ntitt_admin was blocked from inserting content';
  end;
  raise notice 'PASS  4b* live: ntitt_admin insert allowed';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ============================================================================
-- E8: content_items.vimeo_id is unique for videos (one Vimeo video => one row),
-- enforced by a PARTIAL unique index so non-video rows (vimeo_id IS NULL) don't
-- collide. Runs as the bootstrap superuser; reuses the 'vimeo-admin' video the
-- ntitt_admin block above just inserted.
-- ============================================================================
do $$
declare idx_ok boolean;
begin
  select exists (
    select 1 from pg_indexes
    where schemaname = 'public' and tablename = 'content_items'
      and indexname = 'content_items_vimeo_id_key'
      and indexdef ilike '%unique%'
      and indexdef ilike '%vimeo_id IS NOT NULL%'
  ) into idx_ok;
  if not idx_ok then
    raise exception 'FAIL E8: partial unique index content_items_vimeo_id_key missing or not partial on vimeo_id';
  end if;

  -- A second row with an already-present vimeo_id must be rejected.
  begin
    insert into public.content_items (type, title, category, vimeo_id, is_published)
    values ('video', 'dup of admin upload', 'mental_fitness', 'vimeo-admin', true);
    raise exception 'FAIL E8: a duplicate vimeo_id was accepted';
  exception when unique_violation then null;
  end;

  -- But multiple non-video rows (vimeo_id IS NULL) coexist fine -- the index is
  -- partial, so NULLs are not constrained.
  insert into public.content_items (type, title, category, external_url, is_published)
  values ('document', 'e8 doc one', 'tools_tips', 'https://example.com/e8a', true),
         ('document', 'e8 doc two', 'tools_tips', 'https://example.com/e8b', true);

  raise notice 'PASS  E8 live: vimeo_id unique for videos, NULL-safe for non-video content';
end
$$;

-- ============================================================================
-- LIVE RLS test of challenges: ntitt_admin-only definition writes, published
-- visibility, and PRIVATE participation (a member enrols only themselves and
-- never sees another member's enrollment). Reuses usera / userb / the admin and
-- the global content item ef…f1 from the fixtures above.
-- ============================================================================
insert into public.challenges (id, title, category, length_days, is_published) values
  ('caa00000-0000-0000-0000-0000000000c1','Published challenge','mental_fitness',28,true),
  ('caa00000-0000-0000-0000-0000000000c2','Draft challenge','mental_fitness',28,false);
insert into public.challenge_days (id, challenge_id, day_index, content_item_id) values
  ('cda00000-0000-0000-0000-0000000000d1','caa00000-0000-0000-0000-0000000000c1',1,'ef000000-0000-0000-0000-0000000000f1');
-- userb enrols in the published challenge (as the bootstrap superuser, bypassing
-- RLS) so we can prove usera can't see it.
insert into private.challenge_enrollments (user_id, challenge_id) values
  ('b0000000-0000-0000-0000-00000000000b','caa00000-0000-0000-0000-0000000000c1');

-- Replicate Supabase's default public-schema grants (private grants come from
-- the challenges migration itself) so RLS -- not a missing grant -- is the gate.
grant select, insert on public.challenges to authenticated;
grant select on public.challenge_days to authenticated;

-- ---- as usera (Company A, NOT an admin) ----
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare visible int;
begin
  -- TEST 1 (must be BLOCKED): a non-admin cannot author a challenge
  begin
    insert into public.challenges (title, category, length_days, is_published)
    values ('sneaky','mental_fitness',7,true);
    raise exception 'FAIL challenge-write: a non-admin was allowed to create a challenge';
  exception when insufficient_privilege then null;
  end;

  -- TEST 2 (must be VISIBLE / HIDDEN): published seen, draft hidden
  select count(*) into visible from public.challenges where id = 'caa00000-0000-0000-0000-0000000000c1';
  if visible <> 1 then raise exception 'FAIL challenge-read: published challenge not visible to a member'; end if;
  select count(*) into visible from public.challenges where id = 'caa00000-0000-0000-0000-0000000000c2';
  if visible <> 0 then raise exception 'FAIL challenge-read: a draft challenge leaked to a member'; end if;

  -- TEST 3 (must be BLOCKED): enrolling someone else
  begin
    insert into private.challenge_enrollments (user_id, challenge_id)
    values ('b0000000-0000-0000-0000-00000000000b','caa00000-0000-0000-0000-0000000000c1');
    raise exception 'FAIL enrollment-write: a member enrolled another user';
  exception when insufficient_privilege then null;
  end;

  -- TEST 4 (must be ALLOWED): enrolling yourself + marking your own day done
  begin
    insert into private.challenge_enrollments (user_id, challenge_id)
    values ('a0000000-0000-0000-0000-00000000000a','caa00000-0000-0000-0000-0000000000c1');
    insert into private.challenge_day_completions (user_id, challenge_day_id, challenge_id)
    values ('a0000000-0000-0000-0000-00000000000a','cda00000-0000-0000-0000-0000000000d1','caa00000-0000-0000-0000-0000000000c1');
  exception when insufficient_privilege then
    raise exception 'FAIL participation-write: a member was blocked from enrolling/completing their own';
  end;

  -- TEST 5 (must be ISOLATED): usera sees only their own enrollment, never userb's
  select count(*) into visible from private.challenge_enrollments;
  if visible <> 1 then
    raise exception 'FAIL participation-read: expected usera to see exactly 1 (own) enrollment, saw %', visible;
  end if;

  raise notice 'PASS  5* live: non-admin challenge write blocked; draft hidden; participation private + self-only';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- as the ntitt_admin: authoring a challenge must succeed ----
select set_config('request.jwt.claim.sub', 'ee000000-0000-0000-0000-0000000000ad', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  begin
    insert into public.challenges (title, category, length_days, is_published, created_by)
    values ('admin challenge','mental_fitness',30,true,'ee000000-0000-0000-0000-0000000000ad');
  exception when insufficient_privilege then
    raise exception 'FAIL challenge-write: an ntitt_admin was blocked from creating a challenge';
  end;
  raise notice 'PASS  5** live: ntitt_admin challenge authoring allowed';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ============================================================================
-- LIVE RLS test of step_entries (Track 2 · D2): a member reads and writes ONLY
-- their own steps -- private and never-reportable, exactly like sleep/day
-- rating. Reuses usera (Company A) / userb (Company B) from the fixtures above.
-- ============================================================================
-- userb logs steps as the bootstrap superuser (bypassing RLS) so we can prove
-- usera can neither see them nor write them.
insert into private.step_entries (user_id, entry_date, steps) values
  ('b0000000-0000-0000-0000-00000000000b', '2026-08-13', 6000);

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int;
begin
  -- TEST 1 (must be BLOCKED): logging steps as another user
  begin
    insert into private.step_entries (user_id, entry_date, steps)
    values ('b0000000-0000-0000-0000-00000000000b', '2026-08-12', 1234);
    raise exception 'FAIL steps-write: a member logged steps for another user';
  exception when insufficient_privilege then null;
  end;

  -- TEST 2 (must be ALLOWED): logging your own steps
  begin
    insert into private.step_entries (user_id, entry_date, steps)
    values ('a0000000-0000-0000-0000-00000000000a', '2026-08-13', 9000);
  exception when insufficient_privilege then
    raise exception 'FAIL steps-write: a member was blocked from logging their own steps';
  end;

  -- TEST 3 (must be ISOLATED): usera sees only their own row, never userb's
  select count(*) into visible from private.step_entries;
  if visible <> 1 then
    raise exception 'FAIL steps-read: expected usera to see exactly 1 (own) step row, saw %', visible;
  end if;

  raise notice 'PASS  6* live: step_entries own-rows-only (self-write allowed, cross-user blocked + isolated)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ============================================================================
-- LIVE RLS test of the CLEAN STREAK tables (habit_challenges + habit_check_ins):
-- a member creates + marks ONLY their own recovery journey -- private and never
-- visible to anyone else, exactly like step_entries. Reuses usera / userb.
-- ============================================================================
-- userb creates a challenge + a check-in as the bootstrap superuser (bypassing
-- RLS) so we can prove usera can neither see nor write them.
insert into private.habit_challenges (id, user_id, habit_label, target_days, started_on) values
  ('11ab0000-0000-0000-0000-0000000000b1', 'b0000000-0000-0000-0000-00000000000b', 'no smoking', 30, '2026-08-13');
insert into private.habit_check_ins (user_id, habit_challenge_id, check_in_date, outcome) values
  ('b0000000-0000-0000-0000-00000000000b', '11ab0000-0000-0000-0000-0000000000b1', '2026-08-13', 'success');

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int; my_challenge uuid;
begin
  -- TEST 1 (must be BLOCKED): creating a challenge as another user
  begin
    insert into private.habit_challenges (user_id, habit_label, target_days, started_on)
    values ('b0000000-0000-0000-0000-00000000000b', 'no gambling', 7, '2026-08-13');
    raise exception 'FAIL habit-write: a member created a challenge for another user';
  exception when insufficient_privilege then null;
  end;

  -- TEST 2 (must be ISOLATED): usera cannot see userb's challenge or check-in
  select count(*) into visible from private.habit_challenges;
  if visible <> 0 then raise exception 'FAIL habit-read: another user''s challenge leaked (saw %)', visible; end if;
  select count(*) into visible from private.habit_check_ins;
  if visible <> 0 then raise exception 'FAIL habit-read: another user''s check-in leaked (saw %)', visible; end if;

  -- TEST 3 (must be ALLOWED): usera creates their OWN challenge + marks a clean day
  insert into private.habit_challenges (user_id, habit_label, target_days, started_on)
    values ('a0000000-0000-0000-0000-00000000000a', 'no smoking', 7, '2026-08-13')
    returning id into my_challenge;
  insert into private.habit_check_ins (user_id, habit_challenge_id, check_in_date, outcome)
    values ('a0000000-0000-0000-0000-00000000000a', my_challenge, '2026-08-13', 'success');

  -- TEST 4 (must be ISOLATED): usera now sees exactly their own 1 challenge + 1 check-in
  select count(*) into visible from private.habit_challenges;
  if visible <> 1 then raise exception 'FAIL habit-read: expected usera to see exactly 1 (own) challenge, saw %', visible; end if;
  select count(*) into visible from private.habit_check_ins;
  if visible <> 1 then raise exception 'FAIL habit-read: expected usera to see exactly 1 (own) check-in, saw %', visible; end if;

  raise notice 'PASS  6c* live: clean-streak tables own-rows-only (self-write allowed, cross-user blocked + isolated)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ============================================================================
-- LIVE RLS test of stand_entries (STAND daily fundamentals): a member reads +
-- writes ONLY their own day's fundamentals -- private and never visible to
-- anyone else, exactly like the morning/night routines. Reuses usera / userb.
-- ============================================================================
-- userb's stand entry, seeded as the bootstrap superuser (bypassing RLS).
insert into private.stand_entries (user_id, entry_date, won_morning, talked) values
  ('b0000000-0000-0000-0000-00000000000b', '2026-08-13', true, true);

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int;
begin
  -- TEST 1 (must be BLOCKED): writing a stand entry as another user
  begin
    insert into private.stand_entries (user_id, entry_date, won_morning)
    values ('b0000000-0000-0000-0000-00000000000b', '2026-08-14', true);
    raise exception 'FAIL stand-write: a member wrote a stand entry for another user';
  exception when insufficient_privilege then null;
  end;

  -- TEST 2 (must be ISOLATED): usera cannot see userb's stand entry
  select count(*) into visible from private.stand_entries;
  if visible <> 0 then raise exception 'FAIL stand-read: another user''s stand entry leaked (saw %)', visible; end if;

  -- TEST 3 (must be ALLOWED): usera writes their OWN day's fundamentals
  insert into private.stand_entries (user_id, entry_date, won_morning, moved, grateful)
    values ('a0000000-0000-0000-0000-00000000000a', '2026-08-13', true, true, true);

  -- TEST 4 (must be ISOLATED): usera now sees exactly their own 1 entry
  select count(*) into visible from private.stand_entries;
  if visible <> 1 then raise exception 'FAIL stand-read: expected usera to see exactly 1 (own) stand entry, saw %', visible; end if;

  raise notice 'PASS  6d* live: stand_entries own-rows-only (self-write allowed, cross-user blocked + isolated)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ============================================================================
-- LIVE RLS + grant test of earned_badges (Track 2 · D2; finding C2): badges are
-- awarded SERVICE-ROLE ONLY. A member reads only their own, can no longer INSERT
-- any (the member INSERT grant was revoked by 20261013010000), and a badge can't
-- be revoked (no update/delete policy). Both badges are seeded service-side (as
-- the bootstrap superuser), since a member can no longer self-award.
-- ============================================================================
insert into private.earned_badges (user_id, badge_key) values
  ('b0000000-0000-0000-0000-00000000000b', 'first_week'),
  ('a0000000-0000-0000-0000-00000000000a', 'ten_days');

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int;
begin
  -- TEST 1 (must be BLOCKED, finding C2): a member cannot self-award even their
  -- OWN badge any more -- earned_badges is written service-role-side only.
  begin
    insert into private.earned_badges (user_id, badge_key)
    values ('a0000000-0000-0000-0000-00000000000a', 'five_wins');
    raise exception 'FAIL badges-write: a member self-awarded a badge (INSERT must be service-role only)';
  exception when insufficient_privilege then null;
  end;

  -- TEST 2 (must be BLOCKED): awarding a badge to another user, likewise.
  begin
    insert into private.earned_badges (user_id, badge_key)
    values ('b0000000-0000-0000-0000-00000000000b', 'five_wins');
    raise exception 'FAIL badges-write: a member awarded a badge to another user';
  exception when insufficient_privilege then null;
  end;

  -- TEST 3 (must be REVOKE-PROOF): no delete policy/grant -> a member cannot remove a badge
  begin
    delete from private.earned_badges where user_id = 'a0000000-0000-0000-0000-00000000000a';
  exception when insufficient_privilege then null;
  end;

  -- TEST 4 (must be ISOLATED + intact): usera still reads only their own badge
  select count(*) into visible from private.earned_badges;
  if visible <> 1 then
    raise exception 'FAIL badges-read: expected usera to see exactly 1 (own) badge, saw %', visible;
  end if;

  raise notice 'PASS  6b* live: earned_badges service-role-write-only (member self-award blocked, C2), own-rows-read, revoke-proof';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ============================================================================
-- LIVE RLS test of the COMPANY STEP CHALLENGE (Track 2 · D2, brief §2): a
-- company only ever sees an AGGREGATE. An employee can't author a challenge or
-- write the team total; drafts + other companies' challenges are hidden; opt-in
-- is own-rows-only and private; HR reads/writes ONLY their own company; and the
-- shared self-signup pool can never host a challenge. Reuses Company A/B and
-- usera (Company A) / userb (Company B) from the fixtures above.
-- ============================================================================
-- HR admin for Company A (created as an employee by the trigger, then promoted).
insert into auth.users (id, email, raw_user_meta_data) values
  ('40000000-0000-0000-0000-00000000000a','hra@a.test','{"display_name":"hra"}'::jsonb);
update public.profiles set role='hr_admin', company_id='aaaaaaaa-0000-0000-0000-000000000001'
  where id='40000000-0000-0000-0000-00000000000a';

-- Active + draft challenge on Company A, an active one on Company B, and an
-- aggregate row for Company A's active challenge.
insert into public.company_step_challenges
  (id, company_id, title, target_steps, reward_type, reward_name, starts_on, ends_on, status) values
  ('5c000000-0000-0000-0000-0000000000c1','aaaaaaaa-0000-0000-0000-000000000001',
   'October Steps',50000000,'team_experience','Team lunch','2026-10-01','2026-10-31','active'),
  ('5c000000-0000-0000-0000-0000000000c2','aaaaaaaa-0000-0000-0000-000000000001',
   'Draft',1000,'prize_draw','Vouchers','2026-11-01','2026-11-30','draft'),
  ('5c000000-0000-0000-0000-0000000000b1','bbbbbbbb-0000-0000-0000-000000000002',
   'Company B active',1000,'prize_draw','x','2026-10-01','2026-10-31','active');
insert into public.company_step_totals
  (challenge_id, company_id, total_steps, contributor_count, opted_in_count, headcount, target_reached, suppressed) values
  ('5c000000-0000-0000-0000-0000000000c1','aaaaaaaa-0000-0000-0000-000000000001',1200000,8,10,12,false,false);
-- userb has an opt-OUT row on Company A's challenge, to prove usera can't see it.
insert into private.company_step_challenge_optins (user_id, challenge_id, opted_in) values
  ('b0000000-0000-0000-0000-00000000000b','5c000000-0000-0000-0000-0000000000c1',false);

-- Replicate Supabase's default public-schema grants so RLS -- not a missing
-- grant -- is the gate (private opt-in grants come from the migration itself).
grant select, insert, update on public.company_step_challenges to authenticated;
grant select, insert, update on public.company_step_totals to authenticated;

-- ---- as usera (Company A employee, NOT HR) ----
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int;
begin
  -- BLOCKED: a non-HR employee cannot author a challenge
  begin
    insert into public.company_step_challenges
      (company_id, title, target_steps, reward_type, reward_name, starts_on, ends_on, status)
    values ('aaaaaaaa-0000-0000-0000-000000000001','sneaky',1000,'prize_draw','x','2026-12-01','2026-12-31','active');
    raise exception 'FAIL challenge-write: a non-HR employee authored a company challenge';
  exception when insufficient_privilege then null;
  end;

  -- VISIBLE: own company's ACTIVE challenge; HIDDEN: its DRAFT and Company B's
  select count(*) into visible from public.company_step_challenges where id='5c000000-0000-0000-0000-0000000000c1';
  if visible <> 1 then raise exception 'FAIL challenge-read: active challenge not visible to its company employee'; end if;
  select count(*) into visible from public.company_step_challenges where id='5c000000-0000-0000-0000-0000000000c2';
  if visible <> 0 then raise exception 'FAIL challenge-read: a draft challenge leaked to an employee'; end if;
  select count(*) into visible from public.company_step_challenges where id='5c000000-0000-0000-0000-0000000000b1';
  if visible <> 0 then raise exception 'FAIL challenge-read: another company''s challenge leaked to an employee'; end if;

  -- VISIBLE: own company's team total (aggregate only)
  select count(*) into visible from public.company_step_totals where challenge_id='5c000000-0000-0000-0000-0000000000c1';
  if visible <> 1 then raise exception 'FAIL totals-read: own-company team total not visible to employee'; end if;

  -- BLOCKED: an employee cannot INSERT an aggregate row (no insert policy)
  begin
    insert into public.company_step_totals (challenge_id, company_id, total_steps)
    values ('5c000000-0000-0000-0000-0000000000c2','aaaaaaaa-0000-0000-0000-000000000001',999);
    raise exception 'FAIL totals-write: an employee inserted an aggregate row';
  exception when insufficient_privilege then null;
  end;

  -- BLOCKED (silent): an employee's UPDATE hits no row (no update policy);
  -- verified unchanged as superuser below.
  update public.company_step_totals set total_steps=999999999 where challenge_id='5c000000-0000-0000-0000-0000000000c1';

  -- ALLOWED: set my OWN opt-in
  begin
    insert into private.company_step_challenge_optins (user_id, challenge_id, opted_in)
    values ('a0000000-0000-0000-0000-00000000000a','5c000000-0000-0000-0000-0000000000c1',false);
  exception when insufficient_privilege then
    raise exception 'FAIL optin-write: a member was blocked from setting their own opt-in';
  end;

  -- BLOCKED: setting ANOTHER user's opt-in
  begin
    insert into private.company_step_challenge_optins (user_id, challenge_id, opted_in)
    values ('b0000000-0000-0000-0000-00000000000b','5c000000-0000-0000-0000-0000000000c1',true);
    raise exception 'FAIL optin-write: a member set another user''s opt-in';
  exception when insufficient_privilege then null;
  end;

  -- ISOLATED: usera sees only their OWN opt-in row, never userb's
  select count(*) into visible from private.company_step_challenge_optins;
  if visible <> 1 then
    raise exception 'FAIL optin-read: expected usera to see exactly 1 (own) opt-in, saw %', visible;
  end if;

  raise notice 'PASS  7* live: employee cannot author/write aggregates, draft + other-company hidden, opt-in own-rows-only + private';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- the employee's blocked UPDATE must not have changed the aggregate
do $$
declare v bigint;
begin
  select total_steps into v from public.company_step_totals where challenge_id='5c000000-0000-0000-0000-0000000000c1';
  if v <> 1200000 then raise exception 'FAIL totals-write: an employee mutated the team total (now %)', v; end if;
  raise notice 'PASS  7a* the team total is not writable by an employee (unchanged)';
end
$$;

-- ---- as the Company A HR admin ----
select set_config('request.jwt.claim.sub', '40000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int;
begin
  -- HR sees their own company's challenges (incl. draft) + team total
  select count(*) into visible from public.company_step_challenges where company_id='aaaaaaaa-0000-0000-0000-000000000001';
  if visible < 2 then raise exception 'FAIL hr-read: HR cannot see their own company challenges (saw %)', visible; end if;
  select count(*) into visible from public.company_step_totals where challenge_id='5c000000-0000-0000-0000-0000000000c1';
  if visible <> 1 then raise exception 'FAIL hr-read: HR cannot see their own company team total'; end if;

  -- ALLOWED: HR authors a challenge for their OWN company
  begin
    insert into public.company_step_challenges
      (company_id, title, target_steps, reward_type, reward_name, starts_on, ends_on, status, created_by)
    values ('aaaaaaaa-0000-0000-0000-000000000001','HR made',2000000,'charity_donation','Charity','2027-01-01','2027-01-31','draft',
            '40000000-0000-0000-0000-00000000000a');
  exception when insufficient_privilege then
    raise exception 'FAIL hr-write: HR admin blocked from creating their own company challenge';
  end;

  -- BLOCKED: HR authoring a challenge for ANOTHER company
  begin
    insert into public.company_step_challenges
      (company_id, title, target_steps, reward_type, reward_name, starts_on, ends_on, status)
    values ('bbbbbbbb-0000-0000-0000-000000000002','cross',1000,'prize_draw','x','2027-01-01','2027-01-31','draft');
    raise exception 'FAIL hr-write: HR created a challenge for another company';
  exception when insufficient_privilege then null;
  end;

  raise notice 'PASS  7b* live: HR admin reads/writes ONLY their own company challenges + totals';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---- invited-clients-only CHECK: the shared self-signup pool is barred ----
do $$
begin
  begin
    insert into public.company_step_challenges
      (company_id, title, target_steps, reward_type, reward_name, starts_on, ends_on)
    values ('00000000-0000-0000-0000-000000000001','pool',1000,'prize_draw','x','2027-02-01','2027-02-28');
    raise exception 'FAIL direct-guard: a challenge on the shared self-signup pool was allowed';
  exception when check_violation then null;
  end;
  raise notice 'PASS  7c* the shared self-signup pool cannot host a company step challenge (CHECK)';
end
$$;

-- ---- retired reward_type / status values stay barred (tightened CHECKs) -----
-- 20260822000000 dropped 'anthony_visit' and 'pending_confirmation'. Prove the
-- narrowed CHECKs reject them. Inserted as the table owner so RLS is out of the
-- way and a CHECK is the only thing that can bounce an otherwise well-formed row
-- (Company A exists, passes the pool guard, and neither status is 'active' so the
-- one-active-per-company index is not in play). Both inserts must roll back.
do $$
begin
  begin
    insert into public.company_step_challenges
      (company_id, title, target_steps, reward_type, reward_name, starts_on, ends_on, status)
    values ('aaaaaaaa-0000-0000-0000-000000000001','retired reward',1000,'anthony_visit','x','2027-03-01','2027-03-31','draft');
    raise exception 'FAIL retired-reward: reward_type=anthony_visit was accepted after tightening';
  exception when check_violation then null;
  end;

  begin
    insert into public.company_step_challenges
      (company_id, title, target_steps, reward_type, reward_name, starts_on, ends_on, status)
    values ('aaaaaaaa-0000-0000-0000-000000000001','retired status',1000,'prize_draw','x','2027-03-01','2027-03-31','pending_confirmation');
    raise exception 'FAIL retired-status: status=pending_confirmation was accepted after tightening';
  exception when check_violation then null;
  end;

  raise notice 'PASS  7d* retired reward_type/status (anthony_visit / pending_confirmation) are rejected by the tightened CHECKs';
end
$$;

-- ============================================================================
-- LIVE RLS test of EVENTS: published-global reads reach anon; company + draft
-- events never do; ntitt_admin-only authoring; direct booking inserts blocked;
-- and the capacity -> waitlist -> auto-promotion cycle through book_event() /
-- cancel_my_booking(). Reuses Company A/B, usera (A), userb (B) and the admin.
-- ============================================================================
insert into public.events (id, company_id, title, slug, starts_at, capacity, is_published) values
  ('ea000000-0000-0000-0000-0000000000e1', null, 'Global dip', 'global-dip', now() + interval '7 days', 1, true),
  ('ea000000-0000-0000-0000-0000000000e2', 'bbbbbbbb-0000-0000-0000-000000000002', 'Company B meetup', 'company-b-meetup', now() + interval '7 days', null, true),
  ('ea000000-0000-0000-0000-0000000000e3', null, 'Draft dip', 'draft-dip', now() + interval '7 days', null, false);

-- Harness only: vanilla Postgres grants schema USAGE to PUBLIC, but be explicit
-- so the anon read below can't fail for a reason unrelated to the RLS policy.
grant usage on schema public to anon;

-- ---- as anon (the logged-out marketing site) ----
set role anon;
do $$
declare visible int;
begin
  select count(*) into visible from public.events where id = 'ea000000-0000-0000-0000-0000000000e1';
  if visible <> 1 then raise exception 'FAIL events-anon: published global event not visible to anon'; end if;
  select count(*) into visible from public.events where id = 'ea000000-0000-0000-0000-0000000000e2';
  if visible <> 0 then raise exception 'FAIL events-anon: a company-scoped event leaked to anon'; end if;
  select count(*) into visible from public.events where id = 'ea000000-0000-0000-0000-0000000000e3';
  if visible <> 0 then raise exception 'FAIL events-anon: a draft event leaked to anon'; end if;
  raise notice 'PASS  8a* live: anon sees only published GLOBAL events';
end
$$;
reset role;

-- ---- PHONE REQUIRED (20261129150000): book_event refuses a member with no
-- number on file -- the requirement is enforced at the database, not just the
-- UI, since any session can call the function directly. usera has no phone yet.
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare n int;
begin
  begin
    perform public.book_event('ea000000-0000-0000-0000-0000000000e1');
    raise exception 'FAIL phone-required: book_event booked a member with no phone on file';
  exception when others then
    if sqlerrm not like '%phone number required%' then raise; end if;
  end;
  select count(*) into n from public.event_bookings
    where event_id = 'ea000000-0000-0000-0000-0000000000e1' and user_id = 'a0000000-0000-0000-0000-00000000000a';
  if n <> 0 then raise exception 'FAIL phone-required: a refused booking still wrote a row'; end if;
  raise notice 'PASS  8p* live: book_event refuses a member with no phone on file (and writes nothing)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- Every member who books below has a number on file.
update public.profiles set phone = '+447400100001' where id = 'a0000000-0000-0000-0000-00000000000a';
update public.profiles set phone = '+447400100002' where id = 'b0000000-0000-0000-0000-00000000000b';

-- ---- as usera (Company A, not admin) ----
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare visible int; st text;
begin
  -- BLOCKED: a non-admin cannot author an event
  begin
    insert into public.events (title, slug, starts_at, is_published)
    values ('sneaky', 'sneaky-ev', now() + interval '1 day', true);
    raise exception 'FAIL events-write: a non-admin created an event';
  exception when insufficient_privilege then null;
  end;

  -- VISIBLE global; HIDDEN another company's event + draft
  select count(*) into visible from public.events where id = 'ea000000-0000-0000-0000-0000000000e1';
  if visible <> 1 then raise exception 'FAIL events-read: global event not visible to a member'; end if;
  select count(*) into visible from public.events where id = 'ea000000-0000-0000-0000-0000000000e2';
  if visible <> 0 then raise exception 'FAIL events-read: another company''s event leaked to a member'; end if;
  select count(*) into visible from public.events where id = 'ea000000-0000-0000-0000-0000000000e3';
  if visible <> 0 then raise exception 'FAIL events-read: a draft event leaked to a member'; end if;

  -- BLOCKED: a direct booking insert (no member insert policy -> function-only)
  begin
    insert into public.event_bookings (event_id, user_id, status)
    values ('ea000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-00000000000a', 'confirmed');
    raise exception 'FAIL booking-write: a direct booking insert bypassed the function';
  exception when insufficient_privilege then null;
  end;

  -- BLOCKED: booking a company event you don't belong to (usera is Company A)
  begin
    perform public.book_event('ea000000-0000-0000-0000-0000000000e2');
    raise exception 'FAIL booking: usera booked another company''s event';
  exception when others then
    if sqlerrm not like '%not bookable%' then raise; end if;
  end;

  -- ALLOWED: book the global event -> confirmed (capacity 1, first in)
  st := public.book_event('ea000000-0000-0000-0000-0000000000e1');
  if st <> 'confirmed' then raise exception 'FAIL booking: first booker not confirmed (got %)', st; end if;

  raise notice 'PASS  8b* live: non-admin cannot author/direct-book; cross-company booking gated; first booker confirmed';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- as userb (Company B): waitlisted on the full global event ----
select set_config('request.jwt.claim.sub', 'b0000000-0000-0000-0000-00000000000b', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare st text; mine int;
begin
  st := public.book_event('ea000000-0000-0000-0000-0000000000e1');
  if st <> 'waitlisted' then raise exception 'FAIL booking: over-capacity booker not waitlisted (got %)', st; end if;

  -- ISOLATION: userb sees only their own booking on the event
  select count(*) into mine from public.event_bookings where event_id = 'ea000000-0000-0000-0000-0000000000e1';
  if mine <> 1 then raise exception 'FAIL booking-read: expected userb to see exactly 1 (own) booking, saw %', mine; end if;

  -- userb CAN book their OWN company's event
  st := public.book_event('ea000000-0000-0000-0000-0000000000e2');
  if st <> 'confirmed' then raise exception 'FAIL booking: a company member could not book their own company event (got %)', st; end if;

  raise notice 'PASS  8c* live: over-capacity -> waitlisted; bookings own-rows isolated; own-company booking allowed';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- usera cancels the last confirmed seat -> userb auto-promoted ----
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  perform public.cancel_my_booking('ea000000-0000-0000-0000-0000000000e1');
  raise notice 'PASS  8d* live: usera cancelled a confirmed seat';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- promotion + confirmed_count verified as the superuser (bypasses RLS)
do $$
declare userb_status text; cc int;
begin
  select status into userb_status from public.event_bookings
    where event_id = 'ea000000-0000-0000-0000-0000000000e1' and user_id = 'b0000000-0000-0000-0000-00000000000b';
  if userb_status <> 'confirmed' then
    raise exception 'FAIL waitlist: userb was not promoted after a cancellation (status %)', userb_status;
  end if;
  select confirmed_count into cc from public.events where id = 'ea000000-0000-0000-0000-0000000000e1';
  if cc <> 1 then raise exception 'FAIL confirmed_count: expected 1 after cancel+promote, got %', cc; end if;
  raise notice 'PASS  8e* live: waitlist auto-promotion + confirmed_count maintained';
end
$$;

-- ---- as the ntitt_admin: authoring + reading the full roster ----
select set_config('request.jwt.claim.sub', 'ee000000-0000-0000-0000-0000000000ad', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare roster int;
begin
  begin
    insert into public.events (title, slug, starts_at, is_published, created_by)
    values ('Admin event', 'admin-event', now() + interval '3 days', true, 'ee000000-0000-0000-0000-0000000000ad');
  exception when insufficient_privilege then
    raise exception 'FAIL events-write: an ntitt_admin was blocked from creating an event';
  end;

  -- admin sees the WHOLE roster (usera cancelled + userb confirmed = 2 rows)
  select count(*) into roster from public.event_bookings where event_id = 'ea000000-0000-0000-0000-0000000000e1';
  if roster < 2 then raise exception 'FAIL roster: ntitt_admin cannot see the full booking roster (saw %)', roster; end if;

  raise notice 'PASS  8f* live: ntitt_admin authors events + reads the full roster';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ============================================================================
-- LIVE test of the PAST-EVENT GUARD (review round 2): book_event() must reject
-- an event that has already started, even though RLS would let the member read
-- it. The guest path already guards this in app code; this proves the member
-- RPC now does too.
-- ============================================================================
insert into public.events (id, company_id, title, slug, starts_at, is_published) values
  ('ea000000-0000-0000-0000-0000000000e9', null, 'Past dip', 'past-dip', now() - interval '1 day', true);

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  begin
    perform public.book_event('ea000000-0000-0000-0000-0000000000e9');
    raise exception 'FAIL past-guard: book_event confirmed a seat on an event that already started';
  exception when others then
    if sqlerrm not like '%already started%' then raise; end if;
  end;
  raise notice 'PASS  8g* live: book_event rejects a past event';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ============================================================================
-- LIVE test of reconcile_event_capacity (review round 2): raising an event's
-- capacity must promote the oldest waitlisters into the freed seats. Set up a
-- capacity-1 event with one confirmed + one waitlisted member (via book_event),
-- then raise the cap and reconcile as the superuser (the function is
-- service_role-only). Fresh event id so it doesn't collide with other fixtures.
-- ============================================================================
insert into public.events (id, company_id, title, slug, starts_at, capacity, is_published) values
  ('ea000000-0000-0000-0000-0000000000ea', null, 'Reconcile dip', 'reconcile-dip', now() + interval '5 days', 1, true);

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$ declare st text; begin
  st := public.book_event('ea000000-0000-0000-0000-0000000000ea');
  if st <> 'confirmed' then raise exception 'FAIL reconcile-setup: usera not confirmed (got %)', st; end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

select set_config('request.jwt.claim.sub', 'b0000000-0000-0000-0000-00000000000b', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$ declare st text; begin
  st := public.book_event('ea000000-0000-0000-0000-0000000000ea');
  if st <> 'waitlisted' then raise exception 'FAIL reconcile-setup: userb not waitlisted (got %)', st; end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

do $$
declare bstatus text; cc int; promoted uuid[]; b_booking uuid;
begin
  -- reconcile is service_role-only: anon/authenticated must NOT hold EXECUTE.
  if has_function_privilege('anon', 'public.reconcile_event_capacity(uuid)', 'execute') then
    raise exception 'FAIL lockdown: anon can execute reconcile_event_capacity';
  end if;
  if has_function_privilege('authenticated', 'public.reconcile_event_capacity(uuid)', 'execute') then
    raise exception 'FAIL lockdown: authenticated can execute reconcile_event_capacity';
  end if;

  update public.events set capacity = 2 where id = 'ea000000-0000-0000-0000-0000000000ea';
  -- reconcile now RETURNS the ids it promoted (review round 3): capture the set
  -- (calling it once, so the promotion still happens here) and assert the
  -- waitlister we set up is in it -- the contract updateEvent relies on to notify
  -- exactly who moved up without a before/after diff.
  select array_agg(booking_id) into promoted
    from public.reconcile_event_capacity('ea000000-0000-0000-0000-0000000000ea');

  select id into b_booking from public.event_bookings
    where event_id = 'ea000000-0000-0000-0000-0000000000ea' and user_id = 'b0000000-0000-0000-0000-00000000000b';
  if promoted is null or not (b_booking = any(promoted)) then
    raise exception 'FAIL reconcile: returned promoted set % did not include the waitlister %', promoted, b_booking;
  end if;

  select status into bstatus from public.event_bookings
    where event_id = 'ea000000-0000-0000-0000-0000000000ea' and user_id = 'b0000000-0000-0000-0000-00000000000b';
  if bstatus <> 'confirmed' then
    raise exception 'FAIL reconcile: waitlister not promoted after capacity rise (status %)', bstatus;
  end if;
  select confirmed_count into cc from public.events where id = 'ea000000-0000-0000-0000-0000000000ea';
  if cc <> 2 then raise exception 'FAIL reconcile: confirmed_count wrong after promote (got %)', cc; end if;
  raise notice 'PASS  8h* live: reconcile_event_capacity promotes waitlisters and returns their ids (service_role-only)';
end
$$;

-- ============================================================================
-- LIVE test of GUEST booking (Phase 2): a 'pending' booking holds no seat;
-- confirm_guest_booking() claims a seat or waitlists; cancel promotes the next
-- guest. Run as the bootstrap superuser (which can execute the service_role-only
-- functions). Fresh event so it doesn't collide with the member-booking fixtures.
-- ============================================================================
insert into public.events (id, company_id, title, slug, starts_at, capacity, is_published) values
  ('ea000000-0000-0000-0000-0000000000e5', null, 'Guest dip', 'guest-dip', now() + interval '10 days', 1, true);
insert into public.event_bookings (id, event_id, guest_name, guest_email, guest_phone, status) values
  ('9b000000-0000-0000-0000-0000000000b1', 'ea000000-0000-0000-0000-0000000000e5', 'Guest One', 'guest1@x.test', '+447400200001', 'pending'),
  ('9b000000-0000-0000-0000-0000000000b2', 'ea000000-0000-0000-0000-0000000000e5', 'Guest Two', 'guest2@x.test', '+447400200002', 'pending');

do $$
declare cc int; s1 text; s2 text; b2 text;
begin
  -- a pending booking consumes no capacity
  select confirmed_count into cc from public.events where id = 'ea000000-0000-0000-0000-0000000000e5';
  if cc <> 0 then raise exception 'FAIL guest: a pending booking consumed a seat (confirmed_count=%)', cc; end if;

  -- confirm first -> confirmed
  s1 := public.confirm_guest_booking('9b000000-0000-0000-0000-0000000000b1');
  if s1 <> 'confirmed' then raise exception 'FAIL guest: first confirm not confirmed (got %)', s1; end if;

  -- confirm second -> waitlisted (capacity 1 taken)
  s2 := public.confirm_guest_booking('9b000000-0000-0000-0000-0000000000b2');
  if s2 <> 'waitlisted' then raise exception 'FAIL guest: over-capacity confirm not waitlisted (got %)', s2; end if;

  -- idempotent re-confirm returns the same status, claims nothing new
  if public.confirm_guest_booking('9b000000-0000-0000-0000-0000000000b1') <> 'confirmed' then
    raise exception 'FAIL guest: re-confirm not idempotent';
  end if;

  -- cancel the confirmed guest -> the waitlisted guest is promoted
  perform public.cancel_guest_booking('9b000000-0000-0000-0000-0000000000b1');
  select status into b2 from public.event_bookings where id = '9b000000-0000-0000-0000-0000000000b2';
  if b2 <> 'confirmed' then raise exception 'FAIL guest: waitlisted guest not promoted after cancel (status %)', b2; end if;
  select confirmed_count into cc from public.events where id = 'ea000000-0000-0000-0000-0000000000e5';
  if cc <> 1 then raise exception 'FAIL guest: confirmed_count wrong after cancel+promote (got %)', cc; end if;

  raise notice 'PASS  9* live: guest pending->confirm->waitlist->promote; pending holds no seat; confirm idempotent';
end
$$;

-- ---- guest functions are service_role-only: anon + authenticated are BLOCKED --
-- (regression guard for the default-PUBLIC-execute-grant bug: without the REVOKE
-- in 20260820000000, either role could call these directly and bypass the token.)
insert into public.event_bookings (id, event_id, guest_name, guest_email, guest_phone, status) values
  ('9b000000-0000-0000-0000-0000000000b3', 'ea000000-0000-0000-0000-0000000000e5', 'Guest Three', 'guest3@x.test', '+447400200003', 'pending');

set role anon;
do $$
begin
  begin
    perform public.confirm_guest_booking('9b000000-0000-0000-0000-0000000000b3');
    raise exception 'FAIL guest-lockdown: anon executed confirm_guest_booking';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cancel_guest_booking('9b000000-0000-0000-0000-0000000000b3');
    raise exception 'FAIL guest-lockdown: anon executed cancel_guest_booking';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS  9b* anon cannot execute the guest booking functions';
end
$$;
reset role;

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
begin
  begin
    perform public.confirm_guest_booking('9b000000-0000-0000-0000-0000000000b3');
    raise exception 'FAIL guest-lockdown: authenticated executed confirm_guest_booking';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cancel_guest_booking('9b000000-0000-0000-0000-0000000000b3');
    raise exception 'FAIL guest-lockdown: authenticated executed cancel_guest_booking';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS  9c* authenticated cannot execute the guest booking functions';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ============================================================================
-- LIVE test of PER-COMPANY event authoring (Phase 3): an hr_admin authors events
-- for their OWN company only (never cross-company, never global, never the pool);
-- their members see the published ones (not drafts, not other companies'); and HR
-- reads the roster of their own events. Reuses Company A/B, hra (Company A HR),
-- usera (Company A), userb (Company B).
-- ============================================================================

-- ---- as the Company A HR admin ----
select set_config('request.jwt.claim.sub', '40000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  -- ALLOWED: a published event for OWN company
  begin
    insert into public.events (id, company_id, title, slug, starts_at, capacity, is_published)
    values ('ea000000-0000-0000-0000-0000000000e6', 'aaaaaaaa-0000-0000-0000-000000000001',
            'Company A social', 'company-a-social', now() + interval '5 days', 5, true);
  exception when insufficient_privilege then
    raise exception 'FAIL hr-event-write: HR blocked from creating an own-company event';
  end;

  -- ALLOWED: a draft too (to prove HR can see its own drafts below)
  insert into public.events (id, company_id, title, slug, starts_at, is_published)
    values ('ea000000-0000-0000-0000-0000000000e7', 'aaaaaaaa-0000-0000-0000-000000000001',
            'Company A draft', 'company-a-draft', now() + interval '6 days', false);

  -- BLOCKED: an event for ANOTHER company
  begin
    insert into public.events (company_id, title, slug, starts_at)
    values ('bbbbbbbb-0000-0000-0000-000000000002', 'cross', 'cross-ev', now() + interval '5 days');
    raise exception 'FAIL hr-event-write: HR created an event for another company';
  exception when insufficient_privilege then null;
  end;

  -- BLOCKED: a GLOBAL event (company_id NULL is ntitt_admin-only)
  begin
    insert into public.events (company_id, title, slug, starts_at)
    values (null, 'sneaky global', 'sneaky-global', now() + interval '5 days');
    raise exception 'FAIL hr-event-write: HR created a global event';
  exception when insufficient_privilege then null;
  end;

  raise notice 'PASS  10a* live: HR authors own-company events; blocked cross-company + global';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- pool guard: even the superuser can't put an event on the shared self-signup pool
do $$
begin
  begin
    insert into public.events (company_id, title, slug, starts_at)
    values ('00000000-0000-0000-0000-000000000001', 'pool', 'pool-ev', now() + interval '5 days');
    raise exception 'FAIL pool-guard: an event on the shared self-signup pool was allowed';
  exception when check_violation then null;
  end;
  raise notice 'PASS  10b* the self-signup pool cannot host a company event (CHECK)';
end
$$;

-- ---- as usera (Company A member): sees the published one, not the draft; books it ----
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare v int; st text;
begin
  select count(*) into v from public.events where id = 'ea000000-0000-0000-0000-0000000000e6';
  if v <> 1 then raise exception 'FAIL member-read: own-company published event not visible to its member'; end if;
  select count(*) into v from public.events where id = 'ea000000-0000-0000-0000-0000000000e7';
  if v <> 0 then raise exception 'FAIL member-read: a company draft leaked to a member'; end if;
  st := public.book_event('ea000000-0000-0000-0000-0000000000e6');
  if st <> 'confirmed' then raise exception 'FAIL member-book: own-company event not bookable (got %)', st; end if;
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- as userb (Company B member): must NOT see Company A's event ----
select set_config('request.jwt.claim.sub', 'b0000000-0000-0000-0000-00000000000b', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare v int;
begin
  select count(*) into v from public.events where id = 'ea000000-0000-0000-0000-0000000000e6';
  if v <> 0 then raise exception 'FAIL member-read: another company''s event leaked to a member'; end if;
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- as the Company A HR admin: sees own drafts + reads the roster ----
select set_config('request.jwt.claim.sub', '40000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare v int;
begin
  select count(*) into v from public.events where id = 'ea000000-0000-0000-0000-0000000000e7';
  if v <> 1 then raise exception 'FAIL hr-read: HR cannot see its own-company draft event'; end if;
  select count(*) into v from public.event_bookings where event_id = 'ea000000-0000-0000-0000-0000000000e6';
  if v <> 1 then raise exception 'FAIL hr-roster: HR cannot read its own-company event bookings (saw %)', v; end if;
  raise notice 'PASS  10c* live: member sees published (not draft), cross-company hidden; HR reads own drafts + roster';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- 11. event-images storage bucket: public read + author-gated writes -----
-- The bucket that backs the event authoring form's image upload. Public read
-- (same rationale as community-images/content-assets); the boundary is that a
-- write is admitted only for an event author — ntitt_admin OR hr_admin — unlike
-- content-assets, which is ntitt_admin only.
do $$
declare is_public boolean; wc text; found boolean := false;
begin
  select public into is_public from storage.buckets where id = 'event-images';
  if is_public is distinct from true then
    raise exception 'event-images bucket missing or not public';
  end if;
  for wc in
    select pg_get_expr(polwithcheck, polrelid)
      from pg_policy where polrelid = 'storage.objects'::regclass and polcmd = 'a'
  loop
    if wc is not null and position('event-images' in wc) > 0 then
      found := true;
      if position('hr_admin' in wc) = 0 or position('ntitt_admin' in wc) = 0 then
        raise exception 'event-images INSERT policy is not gated to both event-author roles: %', wc;
      end if;
    end if;
  end loop;
  if not found then raise exception 'no INSERT policy on storage.objects for event-images'; end if;
  raise notice 'PASS  11  event-images bucket public + writes gated to ntitt_admin/hr_admin';
end
$$;

-- ---- 12. Notice Board: ntitt_admin-only writes; notice-media bucket private --
do $$
declare wc text; is_public boolean;
begin
  select pg_get_expr(polwithcheck, polrelid) into wc
    from pg_policy where polrelid = 'public.notices'::regclass and polcmd = 'a';
  if wc is null then raise exception 'no INSERT policy on notices'; end if;
  if position('ntitt_admin' in wc) = 0 then
    raise exception 'notices INSERT policy is not ntitt_admin gated: %', wc;
  end if;
  -- notices are a members'-app surface: anon must have NO SELECT grant (unlike
  -- events, which anon reads for the marketing site).
  if has_table_privilege('anon', 'public.notices', 'select') then
    raise exception 'anon can read notices (must be members-only)';
  end if;
  select public into is_public from storage.buckets where id = 'notice-media';
  if is_public is null then raise exception 'notice-media bucket missing'; end if;
  -- Locked down (20261110020000): notice images are PRIVATE, served to
  -- authenticated members via read-time signed URLs. The old assertion required
  -- `public = true`; the lockdown reverses it.
  if is_public is distinct from false then
    raise exception 'notice-media bucket is still public (lockdown expects private)';
  end if;
  if exists (
    select 1 from pg_policy where polrelid = 'storage.objects'::regclass
      and polname = 'notice media are publicly readable'
  ) then
    raise exception 'public notice-media read policy still present (lockdown)';
  end if;
  if not exists (
    select 1 from pg_policy where polrelid = 'storage.objects'::regclass
      and polname = 'authenticated users read notice media'
  ) then
    raise exception 'authenticated notice-media read policy missing (lockdown)';
  end if;
  raise notice 'PASS  12  notices writes ntitt_admin-gated; anon has no read; notice-media bucket private';
end
$$;

-- ============================================================================
-- LIVE RLS test of NOTICES: ntitt_admin-only authoring; a member reads a
-- PUBLISHED notice but never a draft. Reuses usera (Company A, non-admin) and the
-- ntitt_admin (ee…ad) created in the content-spine fixtures above.
-- ============================================================================
insert into public.notices (id, title, media_kind, is_published) values
  ('7a000000-0000-0000-0000-0000000000f1', 'Published notice', 'none', true),
  ('7a000000-0000-0000-0000-0000000000f2', 'Draft notice', 'none', false);

-- Replicate Supabase's default public-schema grants so RLS -- not a missing
-- grant -- is the gate (same pattern as the content/challenge blocks above).
grant select, insert on public.notices to authenticated;

-- ---- as usera (Company A, NOT an admin) ----
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare visible int;
begin
  -- BLOCKED: a non-admin cannot author a notice
  begin
    insert into public.notices (title, media_kind, is_published)
    values ('sneaky', 'none', true);
    raise exception 'FAIL notice-write: a non-admin was allowed to author a notice';
  exception when insufficient_privilege then null;
  end;

  -- VISIBLE: a published notice
  select count(*) into visible from public.notices where id = '7a000000-0000-0000-0000-0000000000f1';
  if visible <> 1 then raise exception 'FAIL notice-read: published notice not visible to a member'; end if;

  -- HIDDEN: a draft notice
  select count(*) into visible from public.notices where id = '7a000000-0000-0000-0000-0000000000f2';
  if visible <> 0 then raise exception 'FAIL notice-read: a draft notice leaked to a member'; end if;

  raise notice 'PASS  12a* live: non-admin notice write blocked; published visible, draft hidden';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- as the ntitt_admin: authoring must succeed; media CHECK holds ----
select set_config('request.jwt.claim.sub', 'ee000000-0000-0000-0000-0000000000ad', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  begin
    insert into public.notices (title, media_kind, vimeo_id, is_published, created_by)
    values ('admin vimeo notice', 'vimeo', '123456789', true, 'ee000000-0000-0000-0000-0000000000ad');
  exception when insufficient_privilege then
    raise exception 'FAIL notice-write: an ntitt_admin was blocked from authoring a notice';
  end;

  -- media CHECK: kind='vimeo' with no vimeo_id must be rejected
  begin
    insert into public.notices (title, media_kind, is_published, created_by)
    values ('bad vimeo', 'vimeo', true, 'ee000000-0000-0000-0000-0000000000ad');
    raise exception 'FAIL notice-check: media_kind=vimeo with no vimeo_id was accepted';
  exception when check_violation then null;
  end;

  raise notice 'PASS  12b* live: ntitt_admin authoring allowed; media_kind CHECK enforced';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---- 13. Notice video files (PR2): notice-videos bucket private + admin writes
-- The bucket that backs media_kind='video' (uploaded video files). Locked down
-- (20261110020000): PRIVATE, served to authenticated members via read-time
-- signed URLs; the WRITE policy stays gated to ntitt_admin exactly like
-- notice-media. It's a separate bucket from notice-media because video files need
-- their own (larger) size + video MIME limits.
do $$
declare is_public boolean; wc text; found boolean := false;
begin
  select public into is_public from storage.buckets where id = 'notice-videos';
  if is_public is null then raise exception 'notice-videos bucket missing'; end if;
  if is_public is distinct from false then
    raise exception 'notice-videos bucket is still public (lockdown expects private)';
  end if;
  if exists (
    select 1 from pg_policy where polrelid = 'storage.objects'::regclass
      and polname = 'notice videos are publicly readable'
  ) then
    raise exception 'public notice-videos read policy still present (lockdown)';
  end if;
  if not exists (
    select 1 from pg_policy where polrelid = 'storage.objects'::regclass
      and polname = 'authenticated users read notice videos'
  ) then
    raise exception 'authenticated notice-videos read policy missing (lockdown)';
  end if;
  for wc in
    select pg_get_expr(polwithcheck, polrelid)
      from pg_policy where polrelid = 'storage.objects'::regclass and polcmd = 'a'
  loop
    if wc is not null and position('notice-videos' in wc) > 0 then
      found := true;
      if position('ntitt_admin' in wc) = 0 then
        raise exception 'notice-videos INSERT policy is not ntitt_admin gated: %', wc;
      end if;
    end if;
  end loop;
  if not found then raise exception 'no INSERT policy on storage.objects for notice-videos'; end if;
  raise notice 'PASS  13  notice-videos bucket private + writes gated to ntitt_admin';
end
$$;

-- ---- 14. Thursday Thoughts quote bank seeded contiguously -------------------
-- getDailyQuote resolves a quote via resolveBankPosition(isoWeek, count) =
-- ((isoWeek - 1) % count) + 1, which only lands on a real row when the
-- bank_positions are a contiguous 1..count sequence. Assert the seed applied
-- (15 rows) and the sequence has no gap, so no ISO week resolves to a missing
-- position.
do $$
declare total int; distinct_positions int; min_pos int; max_pos int; blank int;
begin
  select count(*), count(distinct bank_position), min(bank_position), max(bank_position)
    into total, distinct_positions, min_pos, max_pos
    from public.daily_quotes;
  if total <> 15 then
    raise exception 'FAIL daily_quotes: expected 15 seeded quotes, found %', total;
  end if;
  if distinct_positions <> 15 or min_pos <> 1 or max_pos <> 15 then
    raise exception 'FAIL daily_quotes: bank_position is not a contiguous 1..15 (distinct=%, min=%, max=%)', distinct_positions, min_pos, max_pos;
  end if;
  select count(*) into blank from public.daily_quotes where coalesce(btrim(quote_text), '') = '';
  if blank <> 0 then raise exception 'FAIL daily_quotes: % quotes have empty text', blank; end if;
  raise notice 'PASS  14  Thursday Thoughts quote bank seeded contiguously (15 rows, 1..15)';
end
$$;

-- ---- 15. profiles.last_seen_at activity marker + throttled self-touch -------
-- (20260831000000) last_seen_at powers the admin active-users metric. It must be
-- a nullable timestamptz; touch_last_seen() must be SECURITY DEFINER; and a
-- member must NOT be able to write last_seen_at directly (spoofing activity).
do $$
declare col_type text; col_nullable text; is_def boolean;
begin
  select data_type, is_nullable into col_type, col_nullable
    from information_schema.columns
    where table_schema='public' and table_name='profiles' and column_name='last_seen_at';
  if col_type is null then raise exception 'profiles.last_seen_at missing (active-users metric)'; end if;
  if col_type <> 'timestamp with time zone' then
    raise exception 'profiles.last_seen_at is % (expected timestamptz)', col_type;
  end if;
  if col_nullable <> 'YES' then raise exception 'profiles.last_seen_at must be nullable'; end if;

  select p.prosecdef into is_def from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname='public' and p.proname='touch_last_seen';
  if is_def is null then raise exception 'touch_last_seen() missing'; end if;
  if not is_def then raise exception 'touch_last_seen() must be SECURITY DEFINER'; end if;

  if has_column_privilege('authenticated','public.profiles','last_seen_at','update') then
    raise exception 'authenticated can UPDATE profiles.last_seen_at (activity spoofing)';
  end if;
  raise notice 'PASS  15  profiles.last_seen_at present (timestamptz, nullable); touch_last_seen() SECURITY DEFINER; not member-writable';
end
$$;

-- live: touch_last_seen() stamps only the caller's own row; a direct write is
-- refused. Reuses usera / userb (their last_seen_at is null from the fixtures).
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare seen_after timestamptz;
begin
  -- BLOCKED: a direct UPDATE of last_seen_at (no column grant) must be refused
  begin
    update public.profiles set last_seen_at = now() where id = 'a0000000-0000-0000-0000-00000000000a';
    raise exception 'FAIL last_seen: a member wrote last_seen_at directly (spoofable)';
  exception when insufficient_privilege then null;
  end;

  -- ALLOWED: the throttled self-touch stamps the caller's own row
  perform public.touch_last_seen();
  select last_seen_at into seen_after from public.profiles where id='a0000000-0000-0000-0000-00000000000a';
  if seen_after is null then raise exception 'FAIL last_seen: touch_last_seen did not stamp the caller row'; end if;

  raise notice 'PASS  15* live: touch_last_seen stamps the caller; direct member write refused';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ISOLATED: usera's touch must not have stamped userb's row (checked as the
-- bootstrap superuser, which bypasses RLS -- usera can't even see userb's row).
do $$
declare other_seen timestamptz;
begin
  select last_seen_at into other_seen from public.profiles where id='b0000000-0000-0000-0000-00000000000b';
  if other_seen is not null then
    raise exception 'FAIL last_seen: touch_last_seen stamped another user''s row (%)' , other_seen;
  end if;
  raise notice 'PASS  15** touch_last_seen touched only the caller, not other members';
end
$$;

-- ---- 16. content_items video metadata columns (thumbnail_url + vimeo_hash) --
-- (20260901000000) both nullable text, additive; the media CHECK is unchanged.
do $$
declare thumb_type text; thumb_null text; hash_type text; hash_null text;
begin
  select data_type, is_nullable into thumb_type, thumb_null
    from information_schema.columns
    where table_schema='public' and table_name='content_items' and column_name='thumbnail_url';
  if thumb_type is null then raise exception 'content_items.thumbnail_url missing (video posters)'; end if;
  if thumb_type <> 'text' then raise exception 'content_items.thumbnail_url is % (expected text)', thumb_type; end if;
  if thumb_null <> 'YES' then raise exception 'content_items.thumbnail_url must be nullable'; end if;

  select data_type, is_nullable into hash_type, hash_null
    from information_schema.columns
    where table_schema='public' and table_name='content_items' and column_name='vimeo_hash';
  if hash_type is null then raise exception 'content_items.vimeo_hash missing (private video embed)'; end if;
  if hash_type <> 'text' then raise exception 'content_items.vimeo_hash is % (expected text)', hash_type; end if;
  if hash_null <> 'YES' then raise exception 'content_items.vimeo_hash must be nullable'; end if;

  raise notice 'PASS  16  content_items.thumbnail_url + vimeo_hash present (text, nullable)';
end
$$;

-- ---- 17. content topics: seeded, member-readable, ntitt_admin-gated writes --
-- (20260902000000) the editable Library topic taxonomy + its assignment join.
do $$
declare seeded int; ins text; del text; jcmd text; jconf text;
begin
  -- The eight launch topics seeded and slugs unique.
  select count(*) into seeded from public.content_topics;
  if seeded <> 8 then raise exception 'expected 8 seeded content_topics, found %', seeded; end if;
  if not exists (select 1 from public.content_topics where slug = 'identity-loss' and label = 'Identity loss') then
    raise exception 'content_topics seed missing the identity-loss row';
  end if;

  -- Writes are ntitt_admin only (INSERT with_check references profiles+ntitt_admin).
  select pg_get_expr(polwithcheck, polrelid) into ins
    from pg_policy where polrelid = 'public.content_topics'::regclass and polcmd = 'a';
  if ins is null or ins not like '%ntitt_admin%' then
    raise exception 'content_topics INSERT not ntitt_admin-gated: %', ins;
  end if;

  -- The assignment join cascades on item/topic delete (idempotent tagging).
  select confdeltype into jconf from pg_constraint
    where conrelid = 'public.content_item_topics'::regclass and contype = 'f'
    order by conname limit 1;
  if jconf is distinct from 'c' then
    raise exception 'content_item_topics FKs must ON DELETE CASCADE, got %', jconf;
  end if;

  -- Its writes are ntitt_admin-gated too (DELETE using clause).
  select pg_get_expr(polqual, polrelid) into del
    from pg_policy where polrelid = 'public.content_item_topics'::regclass and polcmd = 'd';
  if del is null or del not like '%ntitt_admin%' then
    raise exception 'content_item_topics DELETE not ntitt_admin-gated: %', del;
  end if;

  raise notice 'PASS  17  content_topics seeded (8) + ntitt_admin-gated; content_item_topics cascade join, admin-gated writes';
end
$$;

-- ---- 18. content_progress: private, own-rows-only video resume position ------
-- (20260903000000) sensitive per-member watch position; must be private + RLS
-- scoped to auth.uid()=user_id, exactly like the routines/STAND tables.
do $$
declare pol text; conf text;
begin
  if not exists (
    select 1 from pg_tables where schemaname = 'private' and tablename = 'content_progress'
  ) then
    raise exception 'content_progress must live in the private schema';
  end if;

  -- Own-rows-only: the single FOR ALL policy binds to auth.uid() = user_id.
  select pg_get_expr(polqual, polrelid) into pol
    from pg_policy where polrelid = 'private.content_progress'::regclass and polcmd = '*';
  if pol is null or pol not like '%auth.uid()%' or pol not like '%user_id%' then
    raise exception 'content_progress is not own-rows-only (auth.uid()=user_id): %', pol;
  end if;

  -- Deleting a content item cleans up its progress rows (FK ON DELETE CASCADE).
  select confdeltype into conf from pg_constraint
    where conrelid = 'private.content_progress'::regclass and contype = 'f'
      and confrelid = 'public.content_items'::regclass;
  if conf is distinct from 'c' then
    raise exception 'content_progress -> content_items FK must ON DELETE CASCADE, got %', conf;
  end if;

  raise notice 'PASS  18  content_progress private + own-rows-only; cascades on content delete';
end
$$;

-- ---- 19. content stages: fixed CHECK set, member-readable, admin-gated -------
-- (20260904000000) the "Where you are" journey facet. A fixed 3-value set (no
-- taxonomy table): the stage is a CHECK-constrained column on the assignment
-- join, member-readable, ntitt_admin-write, cascading on content delete.
do $$
declare ins text; del text; conf text; chk int;
begin
  -- The stage set is fixed by a CHECK (start_here / in_it / rebuilding).
  select count(*) into chk from pg_constraint
    where conrelid = 'public.content_item_stages'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) like '%start_here%'
      and pg_get_constraintdef(oid) like '%in_it%'
      and pg_get_constraintdef(oid) like '%rebuilding%';
  if chk < 1 then raise exception 'content_item_stages missing the fixed-stage CHECK'; end if;

  -- Writes are ntitt_admin only (INSERT with_check + DELETE using).
  select pg_get_expr(polwithcheck, polrelid) into ins
    from pg_policy where polrelid = 'public.content_item_stages'::regclass and polcmd = 'a';
  if ins is null or ins not like '%ntitt_admin%' then
    raise exception 'content_item_stages INSERT not ntitt_admin-gated: %', ins;
  end if;
  select pg_get_expr(polqual, polrelid) into del
    from pg_policy where polrelid = 'public.content_item_stages'::regclass and polcmd = 'd';
  if del is null or del not like '%ntitt_admin%' then
    raise exception 'content_item_stages DELETE not ntitt_admin-gated: %', del;
  end if;

  -- The assignment cascades on item delete (idempotent tagging).
  select confdeltype into conf from pg_constraint
    where conrelid = 'public.content_item_stages'::regclass and contype = 'f'
      and confrelid = 'public.content_items'::regclass;
  if conf is distinct from 'c' then
    raise exception 'content_item_stages -> content_items FK must ON DELETE CASCADE, got %', conf;
  end if;

  raise notice 'PASS  19  content_item_stages fixed-stage CHECK; ntitt_admin-gated writes; cascades on content delete';
end
$$;

-- ============================================================================
-- Signup identity & recorded consent (20260908000000): the new profiles
-- identity/consent columns, the community_posts per-post override, the
-- three-level CHECKs, and the self-service grant -- with the consent columns
-- kept OUT of that grant (a consent record a user can rewrite isn't proof).
-- ============================================================================
do $$
declare pref_def text; ov_def text;
begin
  if not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='full_name' and data_type='text') then
    raise exception 'FAIL identity: profiles.full_name (text) missing';
  end if;
  if not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='date_of_birth' and data_type='date') then
    raise exception 'FAIL identity: profiles.date_of_birth (date) missing';
  end if;
  if not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='tc_agreed_at' and data_type='timestamp with time zone') then
    raise exception 'FAIL identity: profiles.tc_agreed_at (timestamptz) missing';
  end if;
  if not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='tc_version' and data_type='text') then
    raise exception 'FAIL identity: profiles.tc_version (text) missing';
  end if;

  -- Preference: NOT NULL, defaults to 'full_name', CHECK covers all three levels.
  if not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='profiles' and column_name='community_identity_preference'
        and is_nullable='NO' and column_default like '%full_name%') then
    raise exception 'FAIL identity: community_identity_preference must be NOT NULL default full_name';
  end if;
  select pg_get_constraintdef(oid) into pref_def from pg_constraint
    where conrelid='public.profiles'::regclass and contype='c'
      and pg_get_constraintdef(oid) ilike '%community_identity_preference%';
  if pref_def is null or pref_def not ilike '%first_name_only%' or pref_def not ilike '%anonymous%' then
    raise exception 'FAIL identity: community_identity_preference CHECK missing a level: %', pref_def;
  end if;

  -- Per-post override on community_posts, nullable, same three-level CHECK.
  if not exists (select 1 from information_schema.columns
      where table_schema='public' and table_name='community_posts' and column_name='identity_override' and data_type='text') then
    raise exception 'FAIL identity: community_posts.identity_override (text) missing';
  end if;
  select pg_get_constraintdef(oid) into ov_def from pg_constraint
    where conrelid='public.community_posts'::regclass and contype='c'
      and pg_get_constraintdef(oid) ilike '%identity_override%';
  if ov_def is null or ov_def not ilike '%first_name_only%' then
    raise exception 'FAIL identity: identity_override CHECK missing: %', ov_def;
  end if;

  -- Self-service grant: member can edit these three, NEVER the consent columns.
  if not has_column_privilege('authenticated','public.profiles','full_name','update')
     or not has_column_privilege('authenticated','public.profiles','date_of_birth','update')
     or not has_column_privilege('authenticated','public.profiles','community_identity_preference','update') then
    raise exception 'FAIL identity: authenticated must UPDATE full_name / date_of_birth / community_identity_preference';
  end if;
  if has_column_privilege('authenticated','public.profiles','tc_agreed_at','update')
     or has_column_privilege('authenticated','public.profiles','tc_version','update') then
    raise exception 'FAIL identity: consent columns (tc_agreed_at/tc_version) must NOT be user-writable';
  end if;

  raise notice 'PASS  20  signup identity + consent columns; 3-level prefs; per-post override; consent service-role-only';
end
$$;

-- ---------------------------------------------------------------------------
-- 21  Performance indexes (Load-Time Teardown, Tier 1). The five hot-path
--     indexes exist. Additive-only, so presence is the assertion -- the query
--     planner picks them; here we prove the migration created them.
-- ---------------------------------------------------------------------------
do $$
begin
  if to_regclass('public.community_posts_feed_idx') is null then
    raise exception 'FAIL perf: community_posts_feed_idx missing (community feed)';
  end if;
  if to_regclass('public.community_posts_company_feed_idx') is null then
    raise exception 'FAIL perf: community_posts_company_feed_idx missing (company feed)';
  end if;
  if to_regclass('public.community_comments_post_idx') is null then
    raise exception 'FAIL perf: community_comments_post_idx missing (comments by post_id)';
  end if;
  if to_regclass('public.content_items_pub_day_created_idx') is null then
    raise exception 'FAIL perf: content_items_pub_day_created_idx missing (Today day carousel)';
  end if;
  if to_regclass('public.content_items_pub_type_created_idx') is null then
    raise exception 'FAIL perf: content_items_pub_type_created_idx missing (Library picked/browse)';
  end if;
  raise notice 'PASS  21  hot-path perf indexes present (community feed + comments + content day/type)';
end
$$;

-- ---------------------------------------------------------------------------
-- 22  Workout Wednesday → Home/Gym (workout_home_gym migration). The library
--     gains a nullable workout_setting enum ('home'/'gym') on content_items,
--     and the never-seeded bespoke bank (workout_weeks + workout_week_exercises)
--     is dropped. Prove the column/enum exist and the old tables are gone, so a
--     re-add can't silently resurrect the parallel pipeline.
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'content_items' and column_name = 'workout_setting'
  ) then
    raise exception 'FAIL workout: content_items.workout_setting column missing';
  end if;
  if not exists (
    select 1 from pg_type where typname = 'workout_setting' and typtype = 'e'
  ) then
    raise exception 'FAIL workout: workout_setting enum type missing';
  end if;
  if to_regclass('public.workout_weeks') is not null then
    raise exception 'FAIL workout: workout_weeks table should have been dropped';
  end if;
  if to_regclass('public.workout_week_exercises') is not null then
    raise exception 'FAIL workout: workout_week_exercises table should have been dropped';
  end if;
  raise notice 'PASS  22  content_items.workout_setting enum present; bespoke workout bank dropped';
end
$$;

-- ---------------------------------------------------------------------------
-- 23  Community feed is not anonymously readable (finding A1, community_anon_
--     read_lock migration). The "read visible" SELECT policies on
--     community_posts / community_comments must be restricted to the
--     authenticated role (never public/anon), and anon must hold no SELECT
--     grant -- so a bare anon key with no session reads nothing. Guards against
--     a re-introduction of the unguarded, role-less global-read policy.
-- ---------------------------------------------------------------------------
do $$
declare leaky int; authed int;
begin
  -- Any "read visible" community SELECT policy applying to public or anon is the leak.
  select count(*) into leaky
    from pg_policies
    where schemaname = 'public'
      and tablename in ('community_posts','community_comments')
      and policyname like 'read visible%'
      and cmd = 'SELECT'
      and ('public' = any(roles) or 'anon' = any(roles));
  if leaky <> 0 then
    raise exception 'FAIL community: % "read visible" SELECT policy(ies) still apply to public/anon', leaky;
  end if;
  -- Both must exist and be authenticated-scoped.
  select count(*) into authed
    from pg_policies
    where schemaname = 'public'
      and tablename in ('community_posts','community_comments')
      and policyname like 'read visible%'
      and cmd = 'SELECT'
      and 'authenticated' = any(roles);
  if authed <> 2 then
    raise exception 'FAIL community: expected 2 authenticated-only read-visible SELECT policies, found %', authed;
  end if;
  if has_table_privilege('anon','public.community_posts','select')
     or has_table_privilege('anon','public.community_comments','select') then
    raise exception 'FAIL community: anon still holds SELECT on community_posts/comments';
  end if;
  raise notice 'PASS  23  community feed not anon-readable (posts/comments SELECT authenticated-only; anon revoked)';
end
$$;

-- ---------------------------------------------------------------------------
-- 24  The SQL anon-handle generator matches the TS one (finding A3,
--     anon_handle_backfill migration). public.generate_anon_handle() is a hand
--     port of generateAnonHandle() (src/lib/identity/preference.ts); a backfilled
--     handle must equal the one the app generates for the same id, or an
--     invited/legacy member's handle would silently change under them. The
--     expected values are computed from the TS implementation for these seeds.
-- ---------------------------------------------------------------------------
do $$
begin
  if public.generate_anon_handle('some-user-id') <> 'Warm Owl'
     or public.generate_anon_handle('a0000000-0000-0000-0000-00000000000a') <> 'Quiet Hare'
     or public.generate_anon_handle('u1') <> 'Bold Lynx'
     or public.generate_anon_handle('') <> 'Quiet Otter' then
    raise exception 'FAIL anon-handle: generate_anon_handle() drifted from the TS generateAnonHandle()';
  end if;
  raise notice 'PASS  24  generate_anon_handle() matches TS generateAnonHandle for known seeds';
end
$$;

-- ---------------------------------------------------------------------------
-- 25  k-anonymity floor on company aggregates (finding B1, kanon_floor
--     migration). Below 5 enrolled employees a "company-wide" figure is one
--     identifiable person's private behaviour, so an hr_admin must see nothing.
--     Enforced in RLS (public.company_headcount() >= 5), not just the app, so a
--     direct API read is gated too. Self-contained fixture: a fresh company with
--     4 employees + an HR admin + a participation row proves the floor blocks;
--     adding a 5th employee proves the SAME HR read clears at exactly 5.
-- ---------------------------------------------------------------------------
reset role;
select set_config('request.jwt.claim.sub', '', false);

insert into public.companies (id, name, slug)
  values ('c1000000-0000-0000-0000-0000000000c1', 'K-Anon Co', 'k-anon-co');

-- Inserting into auth.users fires handle_new_user, which creates a profiles row;
-- we then move each into K-Anon Co and set the role (same shape as the step
-- challenge live test above).
insert into auth.users (id, email, raw_user_meta_data) values
  ('c1000000-0000-0000-0000-0000000000f0','ka-hr@k.test','{"display_name":"kahr"}'::jsonb),
  ('c1000000-0000-0000-0000-0000000000e1','ka-e1@k.test','{"display_name":"kae1"}'::jsonb),
  ('c1000000-0000-0000-0000-0000000000e2','ka-e2@k.test','{"display_name":"kae2"}'::jsonb),
  ('c1000000-0000-0000-0000-0000000000e3','ka-e3@k.test','{"display_name":"kae3"}'::jsonb),
  ('c1000000-0000-0000-0000-0000000000e4','ka-e4@k.test','{"display_name":"kae4"}'::jsonb);
update public.profiles set company_id='c1000000-0000-0000-0000-0000000000c1', role='hr_admin'
  where id='c1000000-0000-0000-0000-0000000000f0';
update public.profiles set company_id='c1000000-0000-0000-0000-0000000000c1', role='employee'
  where id in ('c1000000-0000-0000-0000-0000000000e1','c1000000-0000-0000-0000-0000000000e2',
               'c1000000-0000-0000-0000-0000000000e3','c1000000-0000-0000-0000-0000000000e4');

-- One aggregate row (service_role would write this in prod).
insert into public.company_daily_participation
  (company_id, entry_date, segment, completed_count, eligible_count)
  values ('c1000000-0000-0000-0000-0000000000c1','2026-09-01','morning',3,4);

-- Replicate Supabase's default grant so RLS -- not a missing grant -- is the gate.
grant select on public.company_daily_participation to authenticated;

-- Static: the floor function is SECURITY DEFINER, counts employees, and is wired
-- into all three aggregate read policies.
do $$
declare npol int;
begin
  if not exists (
    select 1 from pg_proc
    where proname = 'company_headcount' and pronamespace = 'public'::regnamespace and prosecdef
  ) then
    raise exception 'company_headcount() missing or not SECURITY DEFINER';
  end if;
  select count(*) into npol from pg_policy
    where polrelid in ('public.company_daily_participation'::regclass,
                       'public.company_review_completions'::regclass,
                       'public.company_support_counts'::regclass)
      and polcmd = 'r'
      and pg_get_expr(polqual, polrelid) like '%company_headcount%';
  if npol <> 3 then
    raise exception 'expected the k-anon floor in all 3 aggregate read policies, found %', npol;
  end if;
  -- company_headcount is now authorization-scoped (scope_company_headcount
  -- migration): a bare call with no JWT claims gets 0. The k-anon RLS reads below
  -- exercise the hr_admin path; this direct count is the PDF-cron / floor-check
  -- path, which runs as the service role -- set that claim locally for the call
  -- (is_local = true, so it resets at the end of this DO block's transaction).
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if public.company_headcount('c1000000-0000-0000-0000-0000000000c1') <> 4 then
    raise exception 'company_headcount miscounted the 4-employee fixture (service-role path)';
  end if;
end
$$;

-- Live (4 employees < 5): the company's own HR admin sees NO participation row.
select set_config('request.jwt.claim.sub', 'c1000000-0000-0000-0000-0000000000f0', false);
set role authenticated;
do $$
declare visible int;
begin
  select count(*) into visible from public.company_daily_participation
    where company_id = 'c1000000-0000-0000-0000-0000000000c1';
  if visible <> 0 then
    raise exception 'FAIL k-anon: HR saw company aggregates below the 5-employee floor';
  end if;
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- A 5th employee joins -> the SAME HR read now clears the floor.
insert into auth.users (id, email, raw_user_meta_data) values
  ('c1000000-0000-0000-0000-0000000000e5','ka-e5@k.test','{"display_name":"kae5"}'::jsonb);
update public.profiles set company_id='c1000000-0000-0000-0000-0000000000c1', role='employee'
  where id = 'c1000000-0000-0000-0000-0000000000e5';

select set_config('request.jwt.claim.sub', 'c1000000-0000-0000-0000-0000000000f0', false);
set role authenticated;
do $$
declare visible int;
begin
  select count(*) into visible from public.company_daily_participation
    where company_id = 'c1000000-0000-0000-0000-0000000000c1';
  if visible <> 1 then
    raise exception 'FAIL k-anon: HR could not see company aggregates at 5 employees';
  end if;
  raise notice 'PASS  25  k-anon floor: company aggregates hidden below 5 employees, visible at 5 (finding B1)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---------------------------------------------------------------------------
-- 26  support_requests inserts are tenant-locked (finding C1,
--     support_requests_tenant_lock migration). private.support_requests is
--     exposed over PostgREST, so the WITH CHECK -- not just the server action --
--     must stop a member of one company filing a request against another: a
--     cross-tenant row would bump the other company's KPI and page its real
--     first-aider. A member of company A may insert only with company_id = A.
--     Reuses usera (a0000000.../company aaaaaaaa...1) and company B (bbbbbbbb...2).
-- ---------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
begin
  -- BLOCKED: a company A member files against company B (cross-tenant).
  begin
    insert into private.support_requests (user_id, company_id, urgency)
    values ('a0000000-0000-0000-0000-00000000000a', 'bbbbbbbb-0000-0000-0000-000000000002', 'urgent');
    raise exception 'FAIL C1: a member filed a support request against another company';
  exception when insufficient_privilege then null;
  end;

  -- ALLOWED: the same member files for their OWN company.
  begin
    insert into private.support_requests (user_id, company_id, urgency)
    values ('a0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'urgent');
  exception when insufficient_privilege then
    raise exception 'FAIL C1: a member was blocked from filing their own company''s support request';
  end;

  raise notice 'PASS  26  support_requests inserts tenant-locked to the caller''s own company (finding C1)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---------------------------------------------------------------------------
-- 27  over-granted writes locked down (findings C2 + C3, lock_privileged_writes
--     migration). profiles INSERT and earned_badges INSERT are no longer
--     granted to anon/authenticated -- the only writers are the SECURITY
--     DEFINER signup trigger and service-role server code. (Grant-level guard;
--     the live earned_badges test above exercises the revoked behavior.)
-- ---------------------------------------------------------------------------
do $$
begin
  if has_table_privilege('authenticated', 'public.profiles', 'insert')
     or has_table_privilege('anon', 'public.profiles', 'insert') then
    raise exception 'C3: public.profiles INSERT still granted to anon/authenticated';
  end if;
  if has_table_privilege('authenticated', 'private.earned_badges', 'insert') then
    raise exception 'C2: private.earned_badges INSERT still granted to authenticated';
  end if;
  raise notice 'PASS  27  profiles + earned_badges INSERT not granted to anon/authenticated (C2, C3)';
end
$$;

-- ---------------------------------------------------------------------------
-- 28  community_posts.shared_badge_key must be a badge the AUTHOR earned
--     (finding C2, second vector). shareBadgeAction checks ownership in app
--     code, but community_posts is member-writable, so a member can POST a wins
--     row directly; the enforce_shared_badge_ownership trigger is the real gate.
--     usera (company A, opted in) genuinely owns 'first_post' (seeded service-
--     side); 'team_mvp' is never awarded to them.
-- ---------------------------------------------------------------------------
grant insert on public.community_posts to authenticated;  -- replicate prod grant
insert into private.earned_badges (user_id, badge_key) values
  ('a0000000-0000-0000-0000-00000000000a', 'first_post');

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
begin
  -- ALLOWED: sharing a badge usera actually earned.
  begin
    insert into public.community_posts (user_id, company_id, scope, board, body, shared_badge_key)
    values ('a0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',
            'global','wins','earned it','first_post');
  exception when others then
    raise exception 'FAIL shared-badge: a genuinely-earned badge share was blocked (%)', sqlerrm;
  end;

  -- BLOCKED: sharing a badge usera never earned (forged, direct POST).
  begin
    insert into public.community_posts (user_id, company_id, scope, board, body, shared_badge_key)
    values ('a0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',
            'global','wins','never earned this','team_mvp');
    raise exception 'FAIL shared-badge: a forged (unearned) shared_badge_key was allowed';
  exception when check_violation then null;
  end;

  -- ALLOWED (control): an ordinary post with no shared badge is unaffected.
  begin
    insert into public.community_posts (user_id, company_id, scope, board, body)
    values ('a0000000-0000-0000-0000-00000000000a','aaaaaaaa-0000-0000-0000-000000000001',
            'global','feed','a normal post');
  exception when others then
    raise exception 'FAIL shared-badge: a normal post (no badge) was blocked (%)', sqlerrm;
  end;

  raise notice 'PASS  28  community_posts shared_badge_key requires a genuinely-earned badge (C2)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---------------------------------------------------------------------------
-- 29  My Routines (private.user_routines + private.user_routine_completions):
--     own-rows RLS with no admin reference, the weekday domain/non-empty checks,
--     one-tick-per-day uniqueness, and cross-user isolation (migration
--     20261110010000). These are user-authored personal data — own-rows only,
--     never aggregated — so a member must see only their own.
-- ---------------------------------------------------------------------------
do $$
declare rsec boolean; pol text;
begin
  select rowsecurity into rsec from pg_tables where schemaname='private' and tablename='user_routines';
  if rsec is distinct from true then raise exception '29: RLS not enabled on private.user_routines'; end if;
  select rowsecurity into rsec from pg_tables where schemaname='private' and tablename='user_routine_completions';
  if rsec is distinct from true then raise exception '29: RLS not enabled on private.user_routine_completions'; end if;

  select pg_get_expr(polqual, polrelid) into pol
    from pg_policy where polrelid='private.user_routines'::regclass limit 1;
  if pol is null or pol not like '%auth.uid()%user_id%' then
    raise exception '29: user_routines policy is not own-rows (auth.uid() = user_id): %', pol;
  end if;
  select pg_get_expr(polqual, polrelid) into pol
    from pg_policy where polrelid='private.user_routine_completions'::regclass limit 1;
  if pol is null or pol not like '%auth.uid()%user_id%' then
    raise exception '29: user_routine_completions policy is not own-rows: %', pol;
  end if;

  if exists (
    select 1 from pg_policy
    where polrelid in ('private.user_routines'::regclass, 'private.user_routine_completions'::regclass)
      and pg_get_expr(polqual, polrelid) ~* 'hr_admin|ntitt_admin'
  ) then
    raise exception '29: a My Routines policy references an admin role -- must be own-rows only';
  end if;

  raise notice 'PASS  29a My Routines RLS is own-rows only, no admin reference';
end
$$;

-- Weekday domain + non-empty checks (run as table owner, so the CHECKs — not RLS
-- — are what reject these). Both inserts must fail, leaving no rows behind.
do $$
begin
  begin
    insert into private.user_routines (user_id, label, weekdays)
      values ('a0000000-0000-0000-0000-00000000000a','bad day','{8}');
    raise exception '29: an out-of-range weekday (8) was allowed';
  exception when check_violation then null;
  end;
  begin
    insert into private.user_routines (user_id, label, weekdays)
      values ('a0000000-0000-0000-0000-00000000000a','no days','{}');
    raise exception '29: an empty weekday set was allowed';
  exception when check_violation then null;
  end;
  raise notice 'PASS  29b weekday domain + non-empty checks hold';
end
$$;

-- usera creates a routine + ticks it; a same-day re-tick is rejected.
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare rid uuid;
begin
  insert into private.user_routines (user_id, label, weekdays, time_of_day)
    values ('a0000000-0000-0000-0000-00000000000a','Gym','{1,3,5}','07:00')
    returning id into rid;
  insert into private.user_routine_completions (user_id, routine_id, completion_date)
    values ('a0000000-0000-0000-0000-00000000000a', rid, current_date);
  begin
    insert into private.user_routine_completions (user_id, routine_id, completion_date)
      values ('a0000000-0000-0000-0000-00000000000a', rid, current_date);
    raise exception '29: a duplicate same-day completion was allowed';
  exception when unique_violation then null;
  end;
  if (select count(*) from private.user_routines) <> 1 then
    raise exception '29: usera should see exactly their own routine';
  end if;
  raise notice 'PASS  29c usera can create a routine + tick it once per day';
end
$$;
reset role;

-- userb must see and touch none of usera's rows.
select set_config('request.jwt.claim.sub', 'b0000000-0000-0000-0000-00000000000b', false);
set role authenticated;
do $$
begin
  if (select count(*) from private.user_routines) <> 0 then
    raise exception '29: userb can see another member''s routines (RLS leak)';
  end if;
  if (select count(*) from private.user_routine_completions) <> 0 then
    raise exception '29: userb can see another member''s completions (RLS leak)';
  end if;
  update private.user_routines set label='hijacked';
  if found then
    raise exception '29: userb was able to update another member''s routine';
  end if;
  raise notice 'PASS  29d userb cannot see or modify usera''s routines';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ============================================================================
-- LIVE RLS test of the BILLING tables (billing_customers + subscriptions):
-- a member may READ only their OWN billing row and may NEVER write either table
-- (all writes are service-role: the Stripe webhook + the start-trial action).
-- Reuses usera / userb. See 20261127000000_subscriptions_schema.sql.
-- ============================================================================
-- Seed one billing row per user as the bootstrap superuser (the service-role
-- analogue, bypassing RLS): userb's to prove isolation, usera's to prove own-read.
insert into public.billing_customers (user_id, stripe_customer_id, trial_started_at) values
  ('b0000000-0000-0000-0000-00000000000b', 'cus_userb', now()),
  ('a0000000-0000-0000-0000-00000000000a', 'cus_usera', now());
insert into public.subscriptions (user_id, source, status, tier, trial_end) values
  ('b0000000-0000-0000-0000-00000000000b', 'app_trial', 'trialing', 'pro', now() + interval '7 days'),
  ('a0000000-0000-0000-0000-00000000000a', 'app_trial', 'trialing', 'pro', now() + interval '7 days');

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int;
begin
  -- TEST 1 (OWN-READ + ISOLATION): usera sees exactly their own 1 row in each
  select count(*) into visible from public.billing_customers;
  if visible <> 1 then raise exception 'FAIL billing-read: expected usera to see exactly 1 (own) billing_customers row, saw %', visible; end if;
  select count(*) into visible from public.subscriptions;
  if visible <> 1 then raise exception 'FAIL billing-read: expected usera to see exactly 1 (own) subscriptions row, saw %', visible; end if;

  -- TEST 2 (must be BLOCKED): a member cannot insert a subscription for themselves
  -- -- only the service role may (no insert grant, no insert policy).
  begin
    insert into public.subscriptions (user_id, source, status, tier)
      values ('a0000000-0000-0000-0000-00000000000a', 'stripe', 'active', 'pro');
    raise exception 'FAIL billing-write: a member inserted a subscription row';
  exception when insufficient_privilege then null;
  end;

  -- TEST 3 (must be BLOCKED): a member cannot update their subscription status
  -- (e.g. self-grant 'active').
  begin
    update public.subscriptions set status = 'active' where user_id = 'a0000000-0000-0000-0000-00000000000a';
    raise exception 'FAIL billing-write: a member updated a subscription row';
  exception when insufficient_privilege then null;
  end;

  -- TEST 4 (must be BLOCKED): a member cannot grant themselves a trial.
  begin
    insert into public.billing_customers (user_id, trial_started_at)
      values ('a0000000-0000-0000-0000-00000000000a', now());
    raise exception 'FAIL billing-write: a member wrote a billing_customers row';
  exception when insufficient_privilege then null;
  end;

  raise notice 'PASS  30 live: billing own-read-only; member writes blocked (service-role only)';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---- 31. subscriptions trial-reminder idempotency column -------------------
-- (20261128000000) nullable timestamptz the trial-reminders cron stamps so an
-- app-trial member is never reminded twice. Additive + service-role written (no
-- member grant), so the existing own-row SELECT exposes it with no grant change.
do $$
declare col_type text;
begin
  select data_type into col_type
    from information_schema.columns
    where table_schema = 'public' and table_name = 'subscriptions' and column_name = 'trial_reminder_sent_at';
  if col_type is null then
    raise exception 'subscriptions.trial_reminder_sent_at missing (trial-reminder idempotency)';
  end if;
  if col_type <> 'timestamp with time zone' then
    raise exception 'subscriptions.trial_reminder_sent_at is % (expected timestamptz)', col_type;
  end if;
  raise notice 'PASS  31  subscriptions.trial_reminder_sent_at (timestamptz) present';
end
$$;

-- ============================================================================
-- LIVE RLS test of company_subscriptions (Phase 2 B2B, 20261128100000): an
-- hr_admin may READ only their OWN company's licence row; another company's
-- hr_admin cannot see it; and a member may NEVER write it (all writes are
-- service-role: the Admin Centre surface + the Stripe webhook). Reuses the
-- Company A / Company B + usera / userb fixtures seeded earlier in this file.
-- ============================================================================
-- Seed one licence for Company A as the bootstrap superuser (service-role
-- analogue). usera → hr_admin of Company A (already company A); userb → hr_admin
-- of Company B (already company B). Company B gets NO licence, to prove isolation.
-- Clear the comp licences the community fixture granted A and B (entitlement,
-- 20261217000000) so this section runs against exactly its intended state.
delete from public.company_subscriptions
  where company_id in ('aaaaaaaa-0000-0000-0000-000000000001', 'bbbbbbbb-0000-0000-0000-000000000002');
insert into public.company_subscriptions
  (company_id, collection_method, seats, per_head_price_pence, interval, status)
  values ('aaaaaaaa-0000-0000-0000-000000000001', 'invoice', 50, 2000, 'month', 'active');
update public.profiles set role = 'hr_admin' where id = 'a0000000-0000-0000-0000-00000000000a';
update public.profiles set role = 'hr_admin' where id = 'b0000000-0000-0000-0000-00000000000b';

select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
set role authenticated;
do $$
declare visible int;
begin
  -- OWN-READ: usera (hr_admin of A) sees exactly their own company's 1 row.
  select count(*) into visible from public.company_subscriptions;
  if visible <> 1 then raise exception 'FAIL company-sub-read: hr_admin A expected 1 own row, saw %', visible; end if;

  -- BLOCKED: a member cannot UPDATE a licence (no write grant/policy).
  begin
    update public.company_subscriptions set seats = 999
      where company_id = 'aaaaaaaa-0000-0000-0000-000000000001';
    raise exception 'FAIL company-sub-write: hr_admin UPDATE-d a licence row';
  exception when insufficient_privilege then null;
  end;

  -- BLOCKED: a member cannot INSERT a licence for their company either.
  begin
    insert into public.company_subscriptions
      (company_id, collection_method, seats, per_head_price_pence, interval, status)
      values ('aaaaaaaa-0000-0000-0000-000000000001', 'card', 1, 100, 'month', 'active');
    raise exception 'FAIL company-sub-write: hr_admin INSERT-ed a licence row';
  exception when insufficient_privilege then null;
  end;
end
$$;

reset role;
select set_config('request.jwt.claim.sub', 'b0000000-0000-0000-0000-00000000000b', false);
set role authenticated;
do $$
declare visible int;
begin
  -- ISOLATION: userb (hr_admin of B, which has no licence) must see 0 rows --
  -- never Company A's licence.
  select count(*) into visible from public.company_subscriptions;
  if visible <> 0 then raise exception 'FAIL company-sub-read: hr_admin B must not see company A licence, saw %', visible; end if;
  raise notice 'PASS  32 live: company_subscriptions hr_admin own-read-only; cross-company hidden; member writes blocked';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- ---------------------------------------------------------------------------
-- 33  company_headcount() is authorization-scoped (audit hardening,
--     scope_company_headcount migration). It was SECURITY DEFINER + granted to
--     `authenticated`, so ANY logged-in user could call it over the PostgREST RPC
--     and read any company's exact employee count. It now returns a real count
--     only to the service role, an ntitt_admin, or the cid's OWN hr_admin; every
--     other caller gets 0. The k-anon RLS floor still works because an hr_admin
--     reading THEIR OWN company is exactly the authorized case (proven in 25).
--     Reuses K-Anon Co (now 5 employees + hr_admin ka-hr c1..f0) and usera
--     (a0..0a, a Company A employee) as the unrelated caller.
-- ---------------------------------------------------------------------------
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);
do $$
begin
  -- BLOCKED: an unrelated authenticated user (Company A employee) learns nothing
  -- about another company's headcount -- the exact cross-tenant probe this closes.
  perform set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  if public.company_headcount('c1000000-0000-0000-0000-0000000000c1') <> 0 then
    raise exception 'FAIL headcount-scope: an unrelated authenticated user read another company''s headcount';
  end if;

  -- ALLOWED: the company's OWN hr_admin gets the real count (the k-anon RLS case).
  perform set_config('request.jwt.claim.sub', 'c1000000-0000-0000-0000-0000000000f0', true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  if public.company_headcount('c1000000-0000-0000-0000-0000000000c1') <> 5 then
    raise exception 'FAIL headcount-scope: the company''s own hr_admin got a wrong/blocked count';
  end if;

  -- ALLOWED: the service role (the day-90 PDF / floor-check path) for any company.
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if public.company_headcount('c1000000-0000-0000-0000-0000000000c1') <> 5 then
    raise exception 'FAIL headcount-scope: the service role was blocked from the real count';
  end if;

  raise notice 'PASS  33 company_headcount scoped: unrelated user 0, own hr_admin + service_role get the real count';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---------------------------------------------------------------------------
-- 34  podcast_guest_consented_at is NOT self-service writable (audit hardening,
--     lock_podcast_consent migration). It is a proof-of-consent record, so only
--     the service-role client may stamp it (updatePodcastGuestOptIn does) --
--     mirroring tc_agreed_at. The member-controlled opt-in + anonymity preference
--     stay writable.
-- ---------------------------------------------------------------------------
do $$
begin
  if has_column_privilege('authenticated','public.profiles','podcast_guest_consented_at','update') then
    raise exception 'authenticated can UPDATE profiles.podcast_guest_consented_at (a forgeable consent record)';
  end if;
  if has_column_privilege('anon','public.profiles','podcast_guest_consented_at','update') then
    raise exception 'anon can UPDATE profiles.podcast_guest_consented_at';
  end if;
  -- The member-controlled columns stay writable (opt-in flow must still work).
  if not has_column_privilege('authenticated','public.profiles','podcast_guest_opt_in','update') then
    raise exception 'authenticated lost UPDATE on profiles.podcast_guest_opt_in (breaks podcast opt-in)';
  end if;
  if not has_column_privilege('authenticated','public.profiles','podcast_guest_anonymity_preference','update') then
    raise exception 'authenticated lost UPDATE on profiles.podcast_guest_anonymity_preference';
  end if;
  raise notice 'PASS  34 podcast_guest_consented_at UPDATE revoked (service-role-only proof); opt-in/anonymity kept';
end
$$;

-- ---------------------------------------------------------------------------
-- 35  Phone numbers (20261129150000). profiles.phone + event_bookings.guest_phone
--     exist, only accept E.164, the member can set their own number but never
--     read anyone else's, and every NEW guest booking must carry one -- while a
--     guest row from before the rule can still be confirmed/cancelled.
-- ---------------------------------------------------------------------------
do $$
declare
  pending_id uuid := '9b000000-0000-0000-0000-0000000000c1';
begin
  if not exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='profiles' and column_name='phone') then
    raise exception 'profiles.phone missing';
  end if;
  if not exists (select 1 from information_schema.columns
                 where table_schema='public' and table_name='event_bookings' and column_name='guest_phone') then
    raise exception 'event_bookings.guest_phone missing';
  end if;

  -- Column grants: member-writable through their own session; never anon.
  if not has_column_privilege('authenticated','public.profiles','phone','update') then
    raise exception 'authenticated cannot UPDATE profiles.phone (breaks Settings + book-time prompt)';
  end if;
  if has_column_privilege('anon','public.profiles','phone','update') then
    raise exception 'anon can UPDATE profiles.phone';
  end if;
  if has_column_privilege('anon','public.profiles','phone','select') then
    raise exception 'anon can SELECT profiles.phone';
  end if;
  if has_column_privilege('anon','public.event_bookings','guest_phone','select') then
    raise exception 'anon can SELECT event_bookings.guest_phone';
  end if;

  -- E.164 CHECKs: free text is refused at the database.
  begin
    update public.profiles set phone = '07400 123456' where id = 'a0000000-0000-0000-0000-00000000000a';
    raise exception 'FAIL phone-format: profiles.phone accepted a non-E.164 value';
  exception when check_violation then null;
  end;
  begin
    insert into public.event_bookings (event_id, guest_name, guest_email, guest_phone, status)
    values ('ea000000-0000-0000-0000-0000000000e5', 'Bad', 'bad@x.test', 'call me', 'pending');
    raise exception 'FAIL phone-format: guest_phone accepted a non-E.164 value';
  exception when check_violation then null;
  end;

  -- A new guest booking without a phone is refused...
  begin
    insert into public.event_bookings (event_id, guest_name, guest_email, status)
    values ('ea000000-0000-0000-0000-0000000000e5', 'No Phone', 'nophone@x.test', 'pending');
    raise exception 'FAIL guest-phone: a guest booking was created without a phone';
  exception when not_null_violation then null;
  end;

  -- ...but a guest row from BEFORE the rule (simulated: trigger off for the
  -- insert) can still change status, so pre-existing pending bookings confirm.
  alter table public.event_bookings disable trigger event_bookings_require_guest_phone;
  insert into public.event_bookings (id, event_id, guest_name, guest_email, status)
  values (pending_id, 'ea000000-0000-0000-0000-0000000000e5', 'Legacy Guest', 'legacy@x.test', 'pending');
  alter table public.event_bookings enable trigger event_bookings_require_guest_phone;
  update public.event_bookings set status = 'cancelled', updated_at = now() where id = pending_id;
  -- ...and it can be given a number later (the guest re-submits the form).
  update public.event_bookings set guest_phone = '+447400200009' where id = pending_id;
  -- Once set, a guest's number can't be cleared.
  begin
    update public.event_bookings set guest_phone = null where id = pending_id;
    raise exception 'FAIL guest-phone: a guest booking''s number was cleared';
  exception when not_null_violation then null;
  end;
  delete from public.event_bookings where id = pending_id;

  -- Member bookings never need guest_phone (their number lives on profiles).
  if exists (select 1 from public.event_bookings where user_id is not null and guest_phone is not null) then
    raise exception 'FAIL guest-phone: a member booking carries a guest_phone';
  end if;

  raise notice 'PASS  35 phone columns E.164-checked; member-writable, never anon; new guest bookings require one';
end
$$;

-- 35b LIVE: a member sets their own number, and can't read another member's.
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare mine text; theirs int;
begin
  update public.profiles set phone = '+447400100011' where id = 'a0000000-0000-0000-0000-00000000000a';
  select phone into mine from public.profiles where id = 'a0000000-0000-0000-0000-00000000000a';
  if mine is distinct from '+447400100011' then
    raise exception 'FAIL phone-self: member could not set their own number (got %)', mine;
  end if;
  select count(*) into theirs from public.profiles where id = 'b0000000-0000-0000-0000-00000000000b';
  if theirs <> 0 then raise exception 'FAIL phone-privacy: a member can read another member''s profile row'; end if;
  raise notice 'PASS  35b live: member sets own phone; another member''s row (and number) is invisible';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ---------------------------------------------------------------------------
-- 36  Member booking functions are signed-in only (20261129160000). anon must
--     not be able to EXECUTE book_event / cancel_my_booking at all (the default
--     PUBLIC grant is revoked); authenticated + service_role keep it. The
--     earlier live booking tests (8*) already prove members can still book and
--     cancel with these grants, and 35 proves the guest-phone trigger still fires.
-- ---------------------------------------------------------------------------
do $$
begin
  if has_function_privilege('anon','public.book_event(uuid)','execute') then
    raise exception 'anon can EXECUTE book_event';
  end if;
  if has_function_privilege('anon','public.cancel_my_booking(uuid)','execute') then
    raise exception 'anon can EXECUTE cancel_my_booking';
  end if;
  if not has_function_privilege('authenticated','public.book_event(uuid)','execute') then
    raise exception 'authenticated lost EXECUTE on book_event (members can''t book)';
  end if;
  if not has_function_privilege('authenticated','public.cancel_my_booking(uuid)','execute') then
    raise exception 'authenticated lost EXECUTE on cancel_my_booking (members can''t cancel)';
  end if;
  if not has_function_privilege('service_role','public.book_event(uuid)','execute') then
    raise exception 'service_role lost EXECUTE on book_event';
  end if;
  if has_function_privilege('anon','public.require_guest_booking_phone()','execute') then
    raise exception 'anon can EXECUTE require_guest_booking_phone';
  end if;
  raise notice 'PASS  36 book_event/cancel_my_booking: anon blocked; authenticated + service_role kept';
end
$$;

-- 36b LIVE: an anon RPC call is refused by privilege, not merely by the function body.
set role anon;
do $$
begin
  begin
    perform public.book_event('ea000000-0000-0000-0000-0000000000e1');
    raise exception 'FAIL booking-lockdown: anon executed book_event';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.cancel_my_booking('ea000000-0000-0000-0000-0000000000e1');
    raise exception 'FAIL booking-lockdown: anon executed cancel_my_booking';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS  36b live: anon calling book_event/cancel_my_booking -> permission denied';
end
$$;
reset role;

-- 36c LIVE: a signed-in member can still book after the lockdown (fresh event,
-- usera has a phone on file from the 8p fixture).
insert into public.events (id, company_id, title, slug, starts_at, capacity, is_published) values
  ('ea000000-0000-0000-0000-0000000000f6', null, 'Lockdown dip', 'lockdown-dip', now() + interval '9 days', null, true);
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare st text;
begin
  st := public.book_event('ea000000-0000-0000-0000-0000000000f6');
  if st <> 'confirmed' then raise exception 'FAIL booking-lockdown: member booking returned %', st; end if;
  perform public.cancel_my_booking('ea000000-0000-0000-0000-0000000000f6');
  raise notice 'PASS  36c live: a signed-in member still books + cancels after the lockdown';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ============================================================================
-- 37  ENTITLEMENT AT THE DATABASE (security recon H1, 20261217000000).
--     The Pro paywall is enforced by RLS via public.has_full_access(), the SQL
--     mirror of the app's resolveMemberEntitlement. The case table
--     supabase/tests/entitlement_cases.json (passed in by validate_migrations.sh
--     as :entitlement_cases) is ALSO run by vitest against the TS resolver
--     (entitlement.parity.test.ts) -- one truth table, two implementations.
--     Each case here is a REAL member signed in as `authenticated`: we check what
--     has_full_access() returns AND what RLS actually lets them read/write.
-- ============================================================================
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);
select length(set_config('test.entitlement_cases', :'entitlement_cases', false)) as entitlement_cases_bytes;

-- 37a static: the function is hardened and wired into every gated policy.
do $$
declare
  is_definer boolean;
  cfg text;
  missing text;
begin
  select p.prosecdef, array_to_string(p.proconfig, ',') into is_definer, cfg
    from pg_proc p where p.oid = 'public.has_full_access()'::regprocedure;
  if not is_definer then raise exception 'FAIL entitlement: has_full_access() is not SECURITY DEFINER'; end if;
  if cfg is null or cfg not like '%search_path=%' then
    raise exception 'FAIL entitlement: has_full_access() has no pinned search_path (got %)', cfg;
  end if;
  if has_function_privilege('anon', 'public.has_full_access()', 'execute') then
    raise exception 'FAIL entitlement: anon can execute has_full_access()';
  end if;
  if not has_function_privilege('authenticated', 'public.has_full_access()', 'execute') then
    raise exception 'FAIL entitlement: authenticated cannot execute has_full_access() (RLS would error)';
  end if;

  -- Every MEMBER policy on Pro content must call the entitlement function.
  select string_agg(want.tbl || ' :: ' || want.pol, '; ') into missing
  from (values
    ('content_items',      'authenticated read published visible content'),
    ('content_videos',     'authenticated users read content'),
    ('challenges',         'authenticated read published challenges'),
    ('challenge_days',     'authenticated read days of published challenges'),
    ('notices',            'authenticated read published notices'),
    ('daily_quotes',       'authenticated users read daily quotes'),
    ('podcast_episodes',   'authenticated users read podcast episodes'),
    ('community_posts',    'read visible community posts'),
    ('community_posts',    'users create their own community posts'),
    ('community_comments', 'read visible community comments'),
    ('community_comments', 'users create their own community comments'),
    ('community_likes',    'members read their own community likes'),
    ('community_likes',    'users like posts as themselves'),
    ('objects',            'authenticated users read content assets'),
    ('objects',            'authenticated users read notice media'),
    ('objects',            'authenticated users read notice videos')
  ) as want(tbl, pol)
  where not exists (
    select 1 from pg_policies pp
    where pp.tablename = want.tbl and pp.policyname = want.pol
      and coalesce(pp.qual, '') || coalesce(pp.with_check, '') like '%has_full_access()%'
  );
  if missing is not null then
    raise exception 'FAIL entitlement: Pro policy missing or not entitlement-gated: %', missing;
  end if;
  raise notice 'PASS  37a has_full_access(): SECURITY DEFINER, pinned search_path, anon cannot execute, wired into all 16 Pro policies';
end
$$;

-- 37b fixtures: one item of every kind of Pro content. Created as the bootstrap
-- superuser (service-role analogue), then probed as each case member below.
insert into public.content_items (id, type, title, category, is_published) values
  ('e7000000-0000-0000-0000-000000000001', 'text', 'Pro article', 'mental_fitness', true);
insert into public.content_videos (vimeo_id, title, category) values
  ('e7000000001', 'Legacy Pro video', 'mental_fitness');
insert into public.challenges (id, title, category, length_days, is_published) values
  ('e7000000-0000-0000-0000-000000000002', 'Pro challenge', 'mental_fitness', 1, true);
insert into public.challenge_days (challenge_id, day_index) values
  ('e7000000-0000-0000-0000-000000000002', 1);
insert into public.notices (id, title, is_published) values
  ('e7000000-0000-0000-0000-000000000003', 'Pro notice', true);
insert into public.podcast_episodes (episode_number, title, release_date, embed_url) values
  (9701, 'Pro podcast', current_date, 'https://example.invalid/podcast/9701');
insert into public.community_posts (id, user_id, company_id, scope, body) values
  ('e7000000-0000-0000-0000-000000000004', 'a0000000-0000-0000-0000-00000000000a',
   'aaaaaaaa-0000-0000-0000-000000000001', 'global', 'Pro community post');
insert into storage.objects (bucket_id, name) values
  ('content-assets', 'e7/library-doc.pdf'),
  ('notice-media',   'e7/notice-image.png'),
  ('notice-videos',  'e7/notice-clip.mp4');

-- Replicate Supabase's default table privileges for the probed objects so RLS
-- (not a missing grant) is what decides each result.
-- (community_posts is left out: production grants members only its
-- non-identifying columns -- H3, 20261222170000 -- which this probe needs.)
grant select on public.content_items, public.content_videos, public.challenges,
  public.challenge_days, public.notices, public.daily_quotes, public.podcast_episodes
  to authenticated;
grant insert on public.community_posts to authenticated;
grant select on storage.objects to authenticated;

-- 37c LIVE: every shared case, signed in as that member.
do $$
declare
  c jsonb;
  i int := 0;
  uid uuid;
  cid uuid;
  direct constant uuid := '00000000-0000-0000-0000-000000000001';
  want_full boolean;
  got_full boolean;
  n_content int; n_video int; n_chal int; n_day int; n_notice int;
  n_quote int; n_pod int; n_post int; n_obj int;
  wrote boolean;
  saw text;
  failures text := '';
begin
  for c in
    select value from jsonb_array_elements(current_setting('test.entitlement_cases')::jsonb -> 'cases')
  loop
    i := i + 1;
    want_full := (c ->> 'expected') = 'full';
    uid := ('e7e70000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid;

    -- Set up the member (as superuser).
    insert into auth.users (id, email, raw_user_meta_data)
      values (uid, 'entitlement' || i || '@ent.test', '{"display_name":"ent"}'::jsonb);
    if c ->> 'company' = 'partner' then
      cid := ('e7c00000-0000-0000-0000-' || lpad(i::text, 12, '0'))::uuid;
      insert into public.companies (id, name, slug) values (cid, 'Entitlement Co ' || i, 'entitlement-co-' || i);
    else
      cid := direct;
    end if;
    update public.profiles
      set role = (c ->> 'role')::public.user_role, company_id = cid, community_opt_in = true
      where id = uid;
    if jsonb_typeof(c -> 'sub') = 'object' then
      insert into public.subscriptions (user_id, source, status, trial_end, current_period_end)
      values (
        uid,
        case when c -> 'sub' ->> 'status' = 'trialing' then 'app_trial' else 'stripe' end,
        c -> 'sub' ->> 'status',
        now() + ((c -> 'sub' ->> 'trial_end_days')::int * interval '1 day'),
        now() + ((c -> 'sub' ->> 'current_period_end_days')::int * interval '1 day')
      );
    end if;
    if jsonb_typeof(c -> 'company_sub') = 'object' then
      insert into public.company_subscriptions
        (company_id, collection_method, seats, per_head_price_pence, interval, status, current_period_end, grace_until)
      values (
        cid, 'invoice', 10, 0, 'month',
        c -> 'company_sub' ->> 'status',
        now() + ((c -> 'company_sub' ->> 'current_period_end_days')::int * interval '1 day'),
        now() + ((c -> 'company_sub' ->> 'grace_until_days')::int * interval '1 day')
      );
    end if;

    -- Probe AS the member.
    perform set_config('request.jwt.claim.sub', uid::text, true);
    perform set_config('request.jwt.claim.role', 'authenticated', true);
    execute 'set local role authenticated';

    got_full := public.has_full_access();
    select count(*) into n_content from public.content_items where id = 'e7000000-0000-0000-0000-000000000001';
    select count(*) into n_video   from public.content_videos where vimeo_id = 'e7000000001';
    select count(*) into n_chal    from public.challenges where id = 'e7000000-0000-0000-0000-000000000002';
    select count(*) into n_day     from public.challenge_days where challenge_id = 'e7000000-0000-0000-0000-000000000002';
    select count(*) into n_notice  from public.notices where id = 'e7000000-0000-0000-0000-000000000003';
    select count(*) into n_quote   from public.daily_quotes;
    select count(*) into n_pod     from public.podcast_episodes where episode_number = 9701;
    select count(*) into n_post    from public.community_posts where id = 'e7000000-0000-0000-0000-000000000004';
    select count(*) into n_obj     from storage.objects where name like 'e7/%';
    begin
      insert into public.community_posts (user_id, company_id, scope, body)
        values (uid, cid, 'company', 'entitlement probe');
      wrote := true;
    exception when insufficient_privilege then
      wrote := false;
    end;

    execute 'reset role';
    perform set_config('request.jwt.claim.sub', '', true);
    perform set_config('request.jwt.claim.role', '', true);

    saw := format('fn=%s content=%s video=%s challenge=%s day=%s notice=%s quotes=%s podcast=%s post=%s objects=%s post_write=%s',
                  got_full, n_content, n_video, n_chal, n_day, n_notice, n_quote, n_pod, n_post, n_obj, wrote);
    if want_full then
      if not (got_full and n_content = 1 and n_video = 1 and n_chal = 1 and n_day = 1 and n_notice = 1
              and n_quote >= 1 and n_pod = 1 and n_post = 1 and n_obj = 3 and wrote) then
        failures := failures || format(E'\n  [expected FULL] %s -> %s', c ->> 'name', saw);
      end if;
    else
      if got_full or n_content <> 0 or n_video <> 0 or n_chal <> 0 or n_day <> 0 or n_notice <> 0
         or n_quote <> 0 or n_pod <> 0 or n_post <> 0 or n_obj <> 0 or wrote then
        failures := failures || format(E'\n  [expected FREEMIUM] %s -> %s', c ->> 'name', saw);
      end if;
    end if;
  end loop;

  if i < 25 then raise exception 'FAIL entitlement: only % cases loaded from entitlement_cases.json', i; end if;
  if failures <> '' then raise exception 'FAIL entitlement parity/gating:%', failures; end if;
  raise notice 'PASS  37c live: all % shared entitlement cases -- has_full_access() and RLS agree with the TS resolver; Freemium sees no Pro content and cannot post', i;
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- 37d LIVE: anon cannot call the entitlement function over /rpc.
set role anon;
do $$
begin
  begin
    perform public.has_full_access();
    raise exception 'FAIL entitlement: anon executed has_full_access()';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS  37d live: anon calling has_full_access() -> permission denied';
end
$$;
reset role;

-- ============================================================================
-- 38  ATOMIC APP-TRIAL GRANT (security recon L1, 20261217010000).
--     public.start_app_trial re-checks eligibility and writes the trial + the
--     one-trial guard in ONE transaction, and its insert can never overwrite an
--     existing (e.g. Stripe) subscription row. service_role only.
-- ============================================================================
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

insert into auth.users (id, email, raw_user_meta_data) values
  ('e8000000-0000-0000-0000-000000000001', 'trial-fresh@ent.test', '{"display_name":"t1"}'::jsonb),
  ('e8000000-0000-0000-0000-000000000002', 'trial-paid@ent.test',  '{"display_name":"t2"}'::jsonb),
  ('e8000000-0000-0000-0000-000000000003', 'trial-cust@ent.test',  '{"display_name":"t3"}'::jsonb);

do $$
declare
  r text;
  v_source text; v_status text; v_trial_end timestamptz; v_started timestamptz; v_cust text; v_subid text;
  fresh constant uuid := 'e8000000-0000-0000-0000-000000000001';
  paid  constant uuid := 'e8000000-0000-0000-0000-000000000002';
  cust  constant uuid := 'e8000000-0000-0000-0000-000000000003';
begin
  -- Privileges: never callable by members or anon; callable by the service role.
  if has_function_privilege('anon', 'public.start_app_trial(uuid, timestamptz)', 'execute')
     or has_function_privilege('authenticated', 'public.start_app_trial(uuid, timestamptz)', 'execute') then
    raise exception 'FAIL trial: start_app_trial is executable by anon/authenticated';
  end if;
  if not has_function_privilege('service_role', 'public.start_app_trial(uuid, timestamptz)', 'execute') then
    raise exception 'FAIL trial: service_role cannot execute start_app_trial';
  end if;

  -- First grant: ok, writes a trialing app_trial row AND claims the guard.
  r := public.start_app_trial(fresh, now() + interval '7 days');
  if r <> 'ok' then raise exception 'FAIL trial: fresh grant returned %', r; end if;
  select source, status, trial_end into v_source, v_status, v_trial_end from public.subscriptions where user_id = fresh;
  select trial_started_at into v_started from public.billing_customers where user_id = fresh;
  if v_source <> 'app_trial' or v_status <> 'trialing' or v_trial_end <= now() or v_started is null then
    raise exception 'FAIL trial: fresh grant wrote source=% status=% trial_end=% started=%', v_source, v_status, v_trial_end, v_started;
  end if;

  -- One trial EVER: a second grant is refused and changes nothing.
  r := public.start_app_trial(fresh, now() + interval '30 days');
  if r <> 'already_used' then raise exception 'FAIL trial: second grant returned % (expected already_used)', r; end if;
  if (select trial_end from public.subscriptions where user_id = fresh) <> v_trial_end then
    raise exception 'FAIL trial: a refused second grant extended the trial';
  end if;

  -- NEVER overwrites a paid Stripe subscription.
  insert into public.subscriptions (user_id, source, status, stripe_subscription_id, current_period_end)
    values (paid, 'stripe', 'active', 'sub_paid_e8', now() + interval '25 days');
  r := public.start_app_trial(paid, now() + interval '7 days');
  if r <> 'already_subscribed' then raise exception 'FAIL trial: grant over a Stripe sub returned %', r; end if;
  select source, status, stripe_subscription_id into v_source, v_status, v_subid from public.subscriptions where user_id = paid;
  if v_source <> 'stripe' or v_status <> 'active' or v_subid <> 'sub_paid_e8' then
    raise exception 'FAIL trial: the Stripe subscription row was modified (source=% status=% sub=%)', v_source, v_status, v_subid;
  end if;
  if exists (select 1 from public.billing_customers where user_id = paid and trial_started_at is not null) then
    raise exception 'FAIL trial: a refused grant still claimed the one-trial guard';
  end if;

  -- An existing Stripe customer mapping survives the guard claim untouched.
  insert into public.billing_customers (user_id, stripe_customer_id) values (cust, 'cus_keep_e8');
  r := public.start_app_trial(cust, now() + interval '7 days');
  if r <> 'ok' then raise exception 'FAIL trial: grant for a member with a customer mapping returned %', r; end if;
  select stripe_customer_id, trial_started_at into v_cust, v_started from public.billing_customers where user_id = cust;
  if v_cust is distinct from 'cus_keep_e8' or v_started is null then
    raise exception 'FAIL trial: customer mapping lost or guard not set (cust=% started=%)', v_cust, v_started;
  end if;

  -- Invalid arguments are rejected (a trial that has already ended is never written).
  begin
    perform public.start_app_trial('e8000000-0000-0000-0000-000000000009', now() - interval '1 day');
    raise exception 'FAIL trial: accepted a trial_end in the past';
  exception when invalid_parameter_value then null;
  end;

  raise notice 'PASS  38  start_app_trial: service_role only; one trial ever; never overwrites a Stripe sub; keeps the customer mapping; rejects bad args';
end
$$;

-- 38b LIVE: a signed-in member cannot grant themselves a trial over /rpc.
insert into auth.users (id, email, raw_user_meta_data) values
  ('e8000000-0000-0000-0000-000000000004', 'trial-self@ent.test', '{"display_name":"t4"}'::jsonb);
select set_config('request.jwt.claim.sub', 'e8000000-0000-0000-0000-000000000004', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
begin
  begin
    perform public.start_app_trial('e8000000-0000-0000-0000-000000000004', now() + interval '7 days');
    raise exception 'FAIL trial: a member granted themselves a trial via rpc';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS  38b live: a member calling start_app_trial -> permission denied';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- ============================================================================
-- 39  COMMUNITY IDENTITY LOCKDOWN (security recon H3 + M6, 20261222170000).
--     Members may read only the non-identifying community columns, only their
--     OWN likes, and nothing in the community-images bucket. Posting,
--     commenting, liking, unliking and admin moderation must still work
--     through the member's session.
--     Fixtures reuse Company A/B, usera, userb and the ntitt_admin from above.
-- ============================================================================
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- 39a  Catalog: exactly the intended column grants, nothing table-wide.
do $$
declare
  t record;
  col record;
  allowed text[];
  bad text := '';
begin
  for t in
    select * from (values
      ('public.community_posts',    array['id','company_id','scope','board','body','is_removed','created_at','shared_badge_key']),
      ('public.community_comments', array['id','post_id','parent_comment_id','scope','company_id','body','is_removed','created_at']),
      ('public.community_likes',    array['id','post_id','created_at'])
    ) as v(tbl, cols)
  loop
    allowed := t.cols;
    if has_table_privilege('authenticated', t.tbl, 'select') then
      bad := bad || format('%s: authenticated has table-wide SELECT; ', t.tbl);
    end if;
    if has_table_privilege('anon', t.tbl, 'select') then
      bad := bad || format('%s: anon has table-wide SELECT; ', t.tbl);
    end if;
    for col in
      select attname from pg_attribute
      where attrelid = t.tbl::regclass and attnum > 0 and not attisdropped
    loop
      if has_column_privilege('anon', t.tbl, col.attname, 'select') then
        bad := bad || format('%s.%s readable by anon; ', t.tbl, col.attname);
      end if;
      if has_column_privilege('authenticated', t.tbl, col.attname, 'select') <> (col.attname = any (allowed)) then
        bad := bad || format('%s.%s authenticated SELECT=%s (want %s); ', t.tbl, col.attname,
          has_column_privilege('authenticated', t.tbl, col.attname, 'select'), col.attname = any (allowed));
      end if;
    end loop;
  end loop;
  if bad <> '' then raise exception 'FAIL H3 grants: %', bad; end if;

  -- Likes: the only member read policy is own-rows, still entitlement-gated.
  if exists (select 1 from pg_policies where tablename = 'community_likes'
             and policyname = 'authenticated users read community likes') then
    raise exception 'FAIL H3: the read-every-like policy is still present';
  end if;
  if not exists (
    select 1 from pg_policies
    where tablename = 'community_likes' and cmd = 'SELECT'
      and policyname = 'members read their own community likes'
      and roles = '{authenticated}'
      and qual like '%user_id = ( SELECT auth.uid()%' and qual like '%has_full_access()%'
  ) or (select count(*) from pg_policies where tablename = 'community_likes' and cmd in ('SELECT', 'ALL')) <> 1 then
    raise exception 'FAIL H3: community_likes must have exactly one SELECT policy: own rows, Pro-gated';
  end if;
  raise notice 'PASS  39a community posts/comments/likes: members hold only the non-identifying column grants; likes own-rows only';
end
$$;

-- Fixtures (superuser). userb (Company B) writes an ANONYMOUS global post with
-- a photo, a company-only post, a comment and a like. A third post is the
-- admin's moderation target.
insert into public.community_posts (id, user_id, company_id, scope, body, image_url, identity_override) values
  ('39000000-0000-0000-0000-0000000000a1', 'b0000000-0000-0000-0000-00000000000b',
   'bbbbbbbb-0000-0000-0000-000000000002', 'global', 'anonymous global post',
   'posts/39000000-0000-0000-0000-0000000000a1.jpg', 'anonymous'),
  ('39000000-0000-0000-0000-0000000000b2', 'b0000000-0000-0000-0000-00000000000b',
   'bbbbbbbb-0000-0000-0000-000000000002', 'company', 'company B only', null, null),
  ('39000000-0000-0000-0000-0000000000c3', 'b0000000-0000-0000-0000-00000000000b',
   'bbbbbbbb-0000-0000-0000-000000000002', 'global', 'to be moderated', null, null);
insert into public.community_comments (id, post_id, user_id, scope, company_id, body) values
  ('39000000-0000-0000-0000-0000000000d4', '39000000-0000-0000-0000-0000000000a1',
   'b0000000-0000-0000-0000-00000000000b', 'global', 'bbbbbbbb-0000-0000-0000-000000000002', 'author reply');
insert into public.community_likes (id, post_id, user_id) values
  ('39000000-0000-0000-0000-0000000000e5', '39000000-0000-0000-0000-0000000000a1', 'b0000000-0000-0000-0000-00000000000b');
insert into storage.objects (bucket_id, name) values
  ('community-images', 'posts/39000000-0000-0000-0000-0000000000a1.jpg'),
  ('community-images', 'a0000000-0000-0000-0000-00000000000a/legacy.jpg');

-- Replicate the production write grants (Supabase defaults) these probes use,
-- so RLS -- not a missing grant -- decides every write. SELECT is NOT granted:
-- the migration's column grants are what is under test.
grant insert, delete on public.community_likes to authenticated;
grant insert on public.community_posts, public.community_comments to authenticated;
grant update on public.community_posts to authenticated;
grant select, insert, delete on storage.objects to authenticated;

-- 39b LIVE as usera (Company A, Pro): reads, writes, likes, storage.
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare
  n int;
  my_like uuid;
  probe text;
  anon_post constant uuid := '39000000-0000-0000-0000-0000000000a1';
begin
  -- The feed's own read (MEMBER_POST_COLUMNS) and a head count still work.
  select count(*) into n from (
    select id, company_id, scope, board, body, is_removed, created_at, shared_badge_key
    from public.community_posts where id = anon_post) x;
  if n <> 1 then raise exception 'FAIL H3 live: usera cannot read the non-identifying columns of a global post (saw %)', n; end if;
  select count(*) into n from public.community_posts;
  if n < 1 then raise exception 'FAIL H3 live: a head count over community_posts returned nothing'; end if;

  -- RLS still decides WHICH posts: Company B's company-only post stays hidden.
  select count(*) into n from public.community_posts where id = '39000000-0000-0000-0000-0000000000b2';
  if n <> 0 then raise exception 'FAIL H3 live: usera saw Company B''s company-only post'; end if;

  -- Every identifying column is refused, read directly OR used as a filter
  -- (PostgREST ?user_id=eq.<id> would otherwise confirm an anonymous author).
  foreach probe in array array[
    'select user_id from public.community_posts',
    'select identity_override from public.community_posts',
    'select image_url from public.community_posts',
    'select removed_by from public.community_posts',
    'select removal_reason from public.community_posts',
    'select * from public.community_posts',
    'select id from public.community_posts where user_id = ''b0000000-0000-0000-0000-00000000000b''',
    'select id from public.community_posts where identity_override = ''anonymous''',
    'select user_id from public.community_comments',
    'select removed_by from public.community_comments',
    'select * from public.community_comments',
    'select id from public.community_comments where user_id = ''b0000000-0000-0000-0000-00000000000b''',
    'select user_id from public.community_likes',
    'select * from public.community_likes',
    'select id from public.community_likes where user_id = ''b0000000-0000-0000-0000-00000000000b'''
  ] loop
    begin
      execute probe;
      raise exception 'FAIL H3 live: a member ran: %', probe;
    exception when insufficient_privilege then null;
    end;
  end loop;

  -- The thread read (MEMBER_COMMENT_COLUMNS) still works.
  select count(*) into n from (
    select id, post_id, parent_comment_id, scope, company_id, body, is_removed, created_at
    from public.community_comments where post_id = anon_post) x;
  if n <> 1 then raise exception 'FAIL H3 live: usera cannot read the comment on a visible post (saw %)', n; end if;

  -- Commenting still works: the INSERT policy's sub-query reads
  -- community_posts (id, scope, company_id) as usera.
  begin
    insert into public.community_comments (post_id, user_id, scope, company_id, body)
    values (anon_post, 'a0000000-0000-0000-0000-00000000000a', 'global', 'bbbbbbbb-0000-0000-0000-000000000002', 'reply from A');
  exception when others then
    raise exception 'FAIL H3 live: a legitimate comment was blocked (%)', sqlerrm;
  end;

  -- Posting still works.
  begin
    insert into public.community_posts (user_id, company_id, scope, body)
    values ('a0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'global', 'post from A');
  exception when others then
    raise exception 'FAIL H3 live: a legitimate post was blocked (%)', sqlerrm;
  end;

  -- Likes: userb's like is invisible; usera can like, find their own like by
  -- post, and unlike it by id; they cannot delete userb's like or like as userb.
  select count(*) into n from public.community_likes where post_id = anon_post;
  if n <> 0 then raise exception 'FAIL H3 live: usera can see another member''s like'; end if;
  begin
    insert into public.community_likes (post_id, user_id) values (anon_post, 'a0000000-0000-0000-0000-00000000000a');
  exception when others then
    raise exception 'FAIL H3 live: a legitimate like was blocked (%)', sqlerrm;
  end;
  select count(*) into n from public.community_likes where post_id = anon_post;
  if n <> 1 then raise exception 'FAIL H3 live: usera should see exactly their own like, saw %', n; end if;
  select id into my_like from public.community_likes where post_id = anon_post;
  delete from public.community_likes where id = '39000000-0000-0000-0000-0000000000e5';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL H3 live: usera deleted userb''s like'; end if;
  delete from public.community_likes where id = my_like;
  get diagnostics n = row_count;
  if n <> 1 then raise exception 'FAIL H3 live: usera could not unlike their own like (deleted %)', n; end if;
  begin
    insert into public.community_likes (post_id, user_id) values (anon_post, 'b0000000-0000-0000-0000-00000000000b');
    raise exception 'FAIL H3 live: usera inserted a like as userb';
  exception when insufficient_privilege then null;
  end;

  -- M6: no community photo is listable or downloadable with a member session,
  -- not even one in the member's own legacy folder; and members cannot upload
  -- into (or delete from) the bucket.
  select count(*) into n from storage.objects where bucket_id = 'community-images';
  if n <> 0 then raise exception 'FAIL M6 live: a member can see % community-images object(s)', n; end if;
  begin
    insert into storage.objects (bucket_id, name) values ('community-images', 'a0000000-0000-0000-0000-00000000000a/new.jpg');
    raise exception 'FAIL M6 live: a member uploaded into community-images';
  exception when insufficient_privilege then null;
  end;
  delete from storage.objects where bucket_id = 'community-images';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAIL M6 live: a member deleted % community-images object(s)', n; end if;

  raise notice 'PASS  39b live: member reads only non-identifying columns; posting, commenting, liking and unliking work; no community-images access';
end
$$;
reset role;

-- The superuser view confirms nothing was lost: userb's like and both photos remain.
do $$
begin
  if not exists (select 1 from public.community_likes where id = '39000000-0000-0000-0000-0000000000e5') then
    raise exception 'FAIL H3 live: userb''s like disappeared';
  end if;
  if (select count(*) from storage.objects where bucket_id = 'community-images') <> 2 then
    raise exception 'FAIL M6 live: community-images objects changed under a member session';
  end if;
end
$$;

-- 39c LIVE as the ntitt_admin: moderation (UPDATE ... RETURNING id) still
-- works through the session, and admins can't read author ids either.
select set_config('request.jwt.claim.sub', 'ee000000-0000-0000-0000-0000000000ad', false);
select set_config('request.jwt.claim.role', 'authenticated', false);
set role authenticated;
do $$
declare removed uuid;
begin
  update public.community_posts
     set is_removed = true, removed_by = 'ee000000-0000-0000-0000-0000000000ad',
         removed_at = now(), removal_reason = 'test'
   where id = '39000000-0000-0000-0000-0000000000c3'
  returning id into removed;
  if removed is null then raise exception 'FAIL H3 live: the admin could not remove a post'; end if;
  begin
    perform user_id from public.community_posts;
    raise exception 'FAIL H3 live: an admin session read community_posts.user_id';
  exception when insufficient_privilege then null;
  end;
  raise notice 'PASS  39c live: admin moderation still works through the session; admins read no author ids either';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);
select set_config('request.jwt.claim.role', '', false);

-- 39d LIVE as anon: nothing community-related is readable.
set role anon;
do $$
declare probe text;
begin
  foreach probe in array array[
    'select id from public.community_posts',
    'select id from public.community_comments',
    'select id from public.community_likes'
  ] loop
    begin
      execute probe;
      raise exception 'FAIL H3 live: anon ran: %', probe;
    exception when insufficient_privilege then null;
    end;
  end loop;
  raise notice 'PASS  39d live: anon cannot read community posts, comments or likes';
end
$$;
reset role;

-- ============================================================================
-- 40. Auth Send Email hook replay guard (20261222180000_auth_hook_replay_guard).
-- A webhook-id is accepted once per 10 minutes; a replay is refused; a released
-- claim (failed send) can be claimed again; expired ids are pruned; and nobody
-- but service_role can read the table or call the functions.
-- ============================================================================
set role service_role;
do $$
begin
  if not public.claim_auth_hook_webhook_id('msg_replay_1') then
    raise exception 'FAIL 40: first claim of a new webhook-id was refused';
  end if;
  if public.claim_auth_hook_webhook_id('msg_replay_1') then
    raise exception 'FAIL 40: a replayed webhook-id was accepted';
  end if;

  perform public.release_auth_hook_webhook_id('msg_replay_1');
  if not public.claim_auth_hook_webhook_id('msg_replay_1') then
    raise exception 'FAIL 40: a released webhook-id could not be claimed again (retry after a failed send)';
  end if;

  -- Just inside the window: still a replay. Just outside: pruned and claimable.
  update private.auth_hook_webhook_ids set received_at = now() - interval '9 minutes 50 seconds'
    where webhook_id = 'msg_replay_1';
  if public.claim_auth_hook_webhook_id('msg_replay_1') then
    raise exception 'FAIL 40: a webhook-id seen 9m50s ago was accepted again';
  end if;
  insert into private.auth_hook_webhook_ids (webhook_id, received_at)
    values ('msg_old', now() - interval '11 minutes');
  update private.auth_hook_webhook_ids set received_at = now() - interval '10 minutes 10 seconds'
    where webhook_id = 'msg_replay_1';
  if not public.claim_auth_hook_webhook_id('msg_replay_1') then
    raise exception 'FAIL 40: a webhook-id older than 10 minutes was not pruned';
  end if;
  if exists (select 1 from private.auth_hook_webhook_ids where webhook_id = 'msg_old') then
    raise exception 'FAIL 40: expired webhook-ids are not pruned';
  end if;

  begin
    perform public.claim_auth_hook_webhook_id('');
    raise exception 'FAIL 40: an empty webhook-id was accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.claim_auth_hook_webhook_id(repeat('x', 257));
    raise exception 'FAIL 40: an over-long webhook-id was accepted';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'PASS  40  auth hook replay guard: once per 10 min, replay refused, release + prune work, bad ids rejected';
end
$$;
reset role;

-- 40b members and anonymous callers get nothing: no table access, no RPC.
do $$
declare r text;
begin
  foreach r in array array['authenticated', 'anon'] loop
    execute format('set local role %I', r);
    begin
      perform public.claim_auth_hook_webhook_id('msg_member');
      raise exception 'FAIL 40b: % could call claim_auth_hook_webhook_id', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform public.release_auth_hook_webhook_id('msg_replay_1');
      raise exception 'FAIL 40b: % could call release_auth_hook_webhook_id', r;
    exception when insufficient_privilege then null;
    end;
    begin
      perform 1 from private.auth_hook_webhook_ids;
      raise exception 'FAIL 40b: % could read private.auth_hook_webhook_ids', r;
    exception when insufficient_privilege then null;
    end;
    reset role;
  end loop;
  raise notice 'PASS  40b auth hook replay guard is service_role only (authenticated + anon denied)';
end
$$;
reset role;

-- ---------------------------------------------------------------------------
-- 41  Security Wave 4 PR 6 (migration 20261222000000_security_wave4_pr6).
-- ---------------------------------------------------------------------------

-- 41a M4: a member can no longer UPDATE their own support request (they could
--     mark it 'contacted' or fake delivery_status.escalation and silence the
--     monitor cron). They can still read and file their own; the KPI trigger
--     still fires for a member insert even with EXECUTE revoked on it.
do $$
begin
  if has_table_privilege('authenticated', 'private.support_requests', 'UPDATE') then
    raise exception 'FAIL M4: authenticated still holds UPDATE on private.support_requests';
  end if;
  if not has_table_privilege('authenticated', 'private.support_requests', 'SELECT')
     or not has_table_privilege('authenticated', 'private.support_requests', 'INSERT') then
    raise exception 'FAIL M4: authenticated lost SELECT/INSERT on private.support_requests';
  end if;
end
$$;
select set_config('request.jwt.claim.sub', 'a0000000-0000-0000-0000-00000000000a', false);
create temp table _m4_before as
  select coalesce((select total_count from public.company_support_counts
                    where company_id = 'aaaaaaaa-0000-0000-0000-000000000001'), 0) as n;
grant select on _m4_before to authenticated;
set role authenticated;
do $$
declare v_id uuid; v_after int; v_before int;
begin
  select n into v_before from _m4_before;
  insert into private.support_requests (user_id, company_id, urgency)
    values ('a0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', 'check_in')
    returning id into v_id;
  begin
    update private.support_requests set status = 'contacted' where id = v_id;
    raise exception 'FAIL M4: a member marked their own support request contacted';
  exception when insufficient_privilege then null;
  end;
  begin
    update private.support_requests set delivery_status = '{"escalation":{"reason":"fake"}}' where id = v_id;
    raise exception 'FAIL M4: a member rewrote delivery_status';
  exception when insufficient_privilege then null;
  end;
  if not exists (select 1 from private.support_requests where id = v_id) then
    raise exception 'FAIL M4: a member cannot read their own support request';
  end if;
  reset role;
  select total_count into v_after from public.company_support_counts
    where company_id = 'aaaaaaaa-0000-0000-0000-000000000001';
  if v_after is distinct from v_before + 1 then
    raise exception 'FAIL advisors: increment_support_count did not fire for a member insert (% -> %)', v_before, v_after;
  end if;
  raise notice 'PASS  41a M4: member has no UPDATE on support_requests (status/delivery_status locked); read+insert kept; KPI trigger still fires';
end
$$;
reset role;
select set_config('request.jwt.claim.sub', '', false);

-- 41b M4: record_support_request -- atomic attach-or-insert, service_role only.
set role authenticated;
do $$
begin
  begin
    perform * from private.record_support_request(
      'a0000000-0000-0000-0000-00000000000a', 'aaaaaaaa-0000-0000-0000-000000000001', null, 'urgent', null, 10);
    raise exception 'FAIL M4: a member can call record_support_request';
  exception when insufficient_privilege then null;
  end;
  begin
    perform private.claim_support_alert_route(gen_random_uuid(), 'aaaaaaaa-0000-0000-0000-000000000001', 'initial', true, 3);
    raise exception 'FAIL M4: a member can call claim_support_alert_route';
  exception when insufficient_privilege then null;
  end;
  begin
    perform 1 from private.support_alert_log;
    raise exception 'FAIL M4: a member can read support_alert_log';
  exception when insufficient_privilege then null;
  end;
end
$$;
reset role;

insert into auth.users (id, email, raw_user_meta_data) values
  ('e9000000-0000-0000-0000-000000000001', 'm4-flood@a.test', '{"display_name":"m4"}'::jsonb);
update public.profiles set company_id = 'aaaaaaaa-0000-0000-0000-000000000001'
  where id = 'e9000000-0000-0000-0000-000000000001';

set role service_role;
do $$
declare
  u constant uuid := 'e9000000-0000-0000-0000-000000000001';
  c constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  r1 record; r2 record; r3 record; r4 record; r5 record;
  v_rows int; v_repeats int; v_urgency public.support_urgency; v_method text;
  kpi_before int; kpi_after int;
begin
  reset role;
  select coalesce((select total_count from public.company_support_counts where company_id = c), 0) into kpi_before;
  set role service_role;

  -- First submit: a new request.
  select * into r1 from private.record_support_request(u, c, 'Sam', 'check_in', 'call me', 10);
  if r1.attached or r1.urgency_raised or r1.urgency <> 'check_in' then
    raise exception 'FAIL M4: first submit was not a fresh request (%)', r1;
  end if;

  -- Same urgency within the window: attached, no new row, nothing raised.
  select * into r2 from private.record_support_request(u, c, 'Sam', 'check_in', null, 10);
  if r2.request_id <> r1.request_id or not r2.attached or r2.urgency_raised then
    raise exception 'FAIL M4: a repeat within 10 min was not attached to the open request (%)', r2;
  end if;

  -- Higher urgency within the window: attached AND flagged as raised.
  select * into r3 from private.record_support_request(u, c, 'Sam', 'urgent', 'text me', 10);
  if r3.request_id <> r1.request_id or not r3.attached or not r3.urgency_raised or r3.urgency <> 'urgent' then
    raise exception 'FAIL M4: a raised-urgency repeat was not attached + flagged (%)', r3;
  end if;

  -- Lower urgency never lowers it.
  select * into r4 from private.record_support_request(u, c, 'Sam', 'check_in', null, 10);
  if r4.urgency_raised or r4.urgency <> 'urgent' then
    raise exception 'FAIL M4: a lower-urgency repeat changed the request (%)', r4;
  end if;

  select count(*), max(repeat_count), max(urgency), max(contact_method)
    into v_rows, v_repeats, v_urgency, v_method
    from private.support_requests where user_id = u;
  if v_rows <> 1 or v_repeats <> 3 or v_urgency <> 'urgent' or v_method <> 'text me' then
    raise exception 'FAIL M4: attach bookkeeping wrong (rows=% repeats=% urgency=% method=%)', v_rows, v_repeats, v_urgency, v_method;
  end if;
  reset role;
  select total_count into kpi_after from public.company_support_counts where company_id = c;
  set role service_role;
  if kpi_after <> kpi_before + 1 then
    raise exception 'FAIL M4: attached repeats bumped the support KPI (% -> %)', kpi_before, kpi_after;
  end if;

  -- Once the open request is outside the window, a submit is a NEW request.
  reset role;
  update private.support_requests set created_at = now() - interval '11 minutes' where id = r1.request_id;
  set role service_role;
  select * into r5 from private.record_support_request(u, c, 'Sam', 'check_in', null, 10);
  if r5.attached or r5.request_id = r1.request_id then
    raise exception 'FAIL M4: a submit after the window was attached to the old request';
  end if;

  -- Once the open request is handled, a submit is a NEW request (never swallowed).
  reset role;
  update private.support_requests set status = 'contacted' where id = r5.request_id;
  set role service_role;
  select * into r5 from private.record_support_request(u, c, null, 'talk_today', null, 10);
  if r5.attached then
    raise exception 'FAIL M4: a submit after the request was handled was attached to it';
  end if;

  -- A bad argument is refused rather than guessed at.
  begin
    perform * from private.record_support_request(u, c, null, 'urgent', null, 600);
    raise exception 'FAIL M4: accepted an attach window of 600 minutes';
  exception when invalid_parameter_value then null;
  end;

  raise notice 'PASS  41b M4: record_support_request attaches repeats within 10 min (urgency only rises, no extra row/KPI), new request after window or once handled; service_role only';
end
$$;

-- 41c M4: claim_support_alert_route -- above 3 company alerts an hour, route to
--     the NTITT fallback (only if configured); every claim is logged.
do $$
declare
  c constant uuid := 'aaaaaaaa-0000-0000-0000-000000000001';
  req uuid;
  routes text[] := '{}';
  r text;
  i int;
begin
  select id into req from private.support_requests where company_id = c limit 1;
  for i in 1..4 loop
    routes := routes || private.claim_support_alert_route(req, c, 'initial', true, 3);
  end loop;
  if routes <> array['company','company','company','fallback'] then
    raise exception 'FAIL M4: hourly cap routed %', routes;
  end if;
  -- No fallback configured: the company contact still gets it (never nobody).
  r := private.claim_support_alert_route(req, c, 'urgency_raised', false, 3);
  if r <> 'company' then raise exception 'FAIL M4: with no fallback the alert routed to %', r; end if;
  -- A different company has its own budget.
  r := private.claim_support_alert_route(req, 'bbbbbbbb-0000-0000-0000-000000000002', 'initial', true, 3);
  if r <> 'company' then raise exception 'FAIL M4: another company inherited the cap (%)', r; end if;
  -- Alerts older than an hour don't count.
  reset role;
  update private.support_alert_log set created_at = now() - interval '61 minutes' where company_id = c;
  set role service_role;
  r := private.claim_support_alert_route(req, c, 'initial', true, 3);
  if r <> 'company' then raise exception 'FAIL M4: hour-old alerts still counted (%)', r; end if;
  raise notice 'PASS  41c M4: claim_support_alert_route: 4th company alert in an hour -> fallback; no fallback -> company; per company; 1h window';
end
$$;
reset role;

-- 41d L4: push_subscriptions only accepts https endpoints on known push services
--     (same cases as src/lib/notifications/pushEndpoint.test.ts).
do $$
declare
  u constant uuid := 'a0000000-0000-0000-0000-00000000000a';
  k_p256 constant text := 'B' || repeat('A', 86);
  k_auth constant text := repeat('A', 22);
  e text;
  allowed text[] := array[
    'https://fcm.googleapis.com/fcm/send/dXk3abc:APA91bHq_x-y',
    'https://fcm.googleapis.com/wp/dXk3abc',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABk',
    'https://web.push.apple.com/QGuQyavXutnMH8',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAAB'];
  rejected text[] := array[
    'http://fcm.googleapis.com/fcm/send/abc',
    'https://169.254.169.254/latest/meta-data/',
    'https://localhost/push',
    'https://evil.example/fcm.googleapis.com/',
    'https://fcm.googleapis.com.evil.example/x',
    'https://evilfcm.googleapis.com/x',
    'https://push.apple.com/x',
    'https://evilpush.apple.com.example/x',
    'https://notify.windows.com.evil/x',
    'https://fcm.googleapis.com:8443/x',
    'https://user:pw@fcm.googleapis.com/x',
    'https://FCM.googleapis.com/x',
    'https://fcm.googleapis.com',
    'https://fcm.googleapis.com?x=1',
    'https://fcm.googleapis.com/a b',
    'https://fcm.googleapis.com/a' || chr(9) || 'b',
    'https://fcm.googleapis.com/' || chr(233),
    'https://fcm.googleapis.com/' || repeat('a', 1024),
    ''];
begin
  foreach e in array allowed loop
    begin
      insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (u, e, k_p256, k_auth);
    exception when check_violation then
      raise exception 'FAIL L4: a real push endpoint was refused: %', e;
    end;
  end loop;
  foreach e in array rejected loop
    begin
      insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values (u, e, k_p256, k_auth);
      raise exception 'FAIL L4: a non-push-service endpoint was stored: %', e;
    exception when check_violation then null;
    end;
  end loop;
  begin
    insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
      values (u, 'https://fcm.googleapis.com/fcm/send/keys', repeat('x', 5000), 'y');
    raise exception 'FAIL L4: malformed push keys were stored';
  exception when check_violation then null;
  end;
  delete from public.push_subscriptions where user_id = u;
  raise notice 'PASS  41d L4: push_subscriptions CHECK allows only https endpoints on known push services + well-formed keys';
end
$$;

-- 41e Advisors: every function in public/private pins search_path; no trigger
--     function is callable by anon/authenticated; company_headcount is not
--     callable by anon (members keep it for the k-anon policies).
do $$
declare bad text;
begin
  select string_agg(n.nspname || '.' || p.proname, ', ') into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'private')
     -- extension-owned functions (the harness installs pgcrypto into public)
     -- aren't ours to alter; Supabase keeps extensions in their own schema.
     and not exists (select 1 from pg_depend d
                      where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e')
     and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) cfg where cfg like 'search_path=%');
  if bad is not null then
    raise exception 'FAIL advisors: function(s) without a fixed search_path: %', bad;
  end if;

  select string_agg(n.nspname || '.' || p.proname || ' (' || r.rolname || ')', ', ') into bad
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    cross join (values ('anon'), ('authenticated')) r(rolname)
   where n.nspname in ('public', 'private')
     and p.prorettype = 'trigger'::regtype
     and has_function_privilege(r.rolname, p.oid, 'EXECUTE');
  if bad is not null then
    raise exception 'FAIL advisors: trigger function(s) executable over the API: %', bad;
  end if;

  if has_function_privilege('anon', 'public.company_headcount(uuid)', 'EXECUTE') then
    raise exception 'FAIL advisors: anon can execute company_headcount';
  end if;
  if not has_function_privilege('authenticated', 'public.company_headcount(uuid)', 'EXECUTE') then
    raise exception 'FAIL advisors: members lost company_headcount (k-anon policies need it)';
  end if;
  raise notice 'PASS  41e advisors: search_path pinned everywhere; trigger fns not API-callable; company_headcount not anon-callable';
end
$$;

-- ============================================================================
-- 42. Auth form rate limits (20261222200000_auth_rate_limits.sql).
-- ============================================================================
\echo '── 42. auth form rate limits'

-- 42a Counting: allowed up to the limit, refused after it, fresh after the
--     window, and a refusal leaves the later keys untouched.
do $$
declare i int; n int;
begin
  set local role service_role;
  for i in 1 .. 3 loop
    if not public.hit_auth_rate_limits(array['t:ip', 't:email'], array[3, 10], array[900, 3600]) then
      raise exception 'FAIL 42a: attempt % of 3 was refused', i;
    end if;
  end loop;
  if public.hit_auth_rate_limits(array['t:ip', 't:email'], array[3, 10], array[900, 3600]) then
    raise exception 'FAIL 42a: the attempt over the limit was allowed';
  end if;
  select hits into n from private.auth_rate_limits where key = 't:email';
  if n <> 3 then
    raise exception 'FAIL 42a: a blocked address used up the email allowance (hits %)', n;
  end if;
  -- the last key can refuse too
  if public.hit_auth_rate_limits(array['t:ip2', 't:email'], array[3, 3], array[900, 3600]) then
    raise exception 'FAIL 42a: the email limit was not applied to a new address';
  end if;

  -- refused attempts must not push the window back
  update private.auth_rate_limits set expires_at = now() + interval '5 seconds' where key = 't:ip';
  perform public.hit_auth_rate_limits(array['t:ip'], array[3], array[900]);
  if (select expires_at from private.auth_rate_limits where key = 't:ip') <> now() + interval '5 seconds' then
    raise exception 'FAIL 42a: a refused attempt extended the window';
  end if;

  update private.auth_rate_limits set expires_at = now() - interval '1 second' where key in ('t:ip', 't:ip2');
  if not public.hit_auth_rate_limits(array['t:ip'], array[3], array[900]) then
    raise exception 'FAIL 42a: still refused after the window passed';
  end if;
  if exists (select 1 from private.auth_rate_limits where key = 't:ip2') then
    raise exception 'FAIL 42a: expired rows are not tidied away';
  end if;
  delete from private.auth_rate_limits;
  raise notice 'PASS  42a rate limits: count, refuse, reset, spare later keys, tidy';
end
$$;

-- 42b Malformed calls raise (the app logs it and lets the attempt through)
--     rather than silently counting nothing.
do $$
declare bad text;
begin
  foreach bad in array array[
    $q$select public.hit_auth_rate_limits(array[]::text[], array[]::int[], array[]::int[])$q$,
    $q$select public.hit_auth_rate_limits(null, array[1], array[1])$q$,
    $q$select public.hit_auth_rate_limits(array['a','b'], array[1], array[1,1])$q$,
    $q$select public.hit_auth_rate_limits(array['a'], array[0], array[1])$q$,
    $q$select public.hit_auth_rate_limits(array['a'], array[1], array[null]::int[])$q$,
    $q$select public.hit_auth_rate_limits(array[null]::text[], array[1], array[1])$q$]
  loop
    begin
      execute bad;
      raise exception 'FAIL 42b: accepted %', bad;
    exception when invalid_parameter_value then null;
    end;
  end loop;
  raise notice 'PASS  42b rate limits: malformed calls are rejected';
end
$$;

-- 42c Members and anonymous callers can neither read, change nor use the
--     counters (calling it could lock someone else out).
do $$
declare r text;
begin
  foreach r in array array['anon', 'authenticated'] loop
    if has_function_privilege(r, 'public.hit_auth_rate_limits(text[], integer[], integer[])', 'EXECUTE') then
      raise exception 'FAIL 42c: % can execute hit_auth_rate_limits', r;
    end if;
    if has_table_privilege(r, 'private.auth_rate_limits', 'SELECT, INSERT, UPDATE, DELETE') then
      raise exception 'FAIL 42c: % has access to private.auth_rate_limits', r;
    end if;
  end loop;
  if not (select relrowsecurity from pg_class where oid = 'private.auth_rate_limits'::regclass) then
    raise exception 'FAIL 42c: RLS is off on private.auth_rate_limits';
  end if;
  raise notice 'PASS  42c rate limits: service_role only';
end
$$;

\echo ''
\echo 'ALL ASSERTIONS PASSED'
