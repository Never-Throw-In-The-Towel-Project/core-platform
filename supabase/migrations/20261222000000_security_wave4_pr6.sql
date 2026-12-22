-- ============================================================================
-- Security Wave 4, PR 6: support-request flood handling (M4), push endpoint
-- allowlist (L4), and the Supabase security-advisor findings.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- M4 -- Ask for Support: never block a genuine request, never alert-bomb a
-- first-aider, and no member UPDATE on the row.
-- ----------------------------------------------------------------------------
-- The "own support requests only" policy is FOR ALL and authenticated holds
-- UPDATE (init_schema), so a member could PATCH their own request over REST
-- (Content-Profile: private): set status='contacted' or write a fake
-- delivery_status.escalation and the monitor cron would never escalate it, or
-- rewrite urgency/contact text after the alert went out. The only member-side
-- UPDATE in the app (the delivery_status write in lib/actions/support.ts) now
-- uses the service role, so the grant goes.
--
-- INSERT is deliberately KEPT for now: the previous app build inserts with the
-- member session, and Vercel and the Supabase integration deploy independently
-- on merge -- revoking it here could fail a genuine request in that window. The
-- new build records through private.record_support_request (service role) and
-- only uses the session insert as a last resort, so a follow-up can revoke
-- INSERT once this build is live.
revoke update on private.support_requests from authenticated;

-- SELECT stays (the account export reads own rows). Replace the FOR ALL policy
-- with an explicit SELECT + INSERT pair so no future GRANT UPDATE/DELETE can
-- silently re-open writes through it. Same predicates as before (C1 tenant lock
-- on INSERT).
drop policy if exists "own support requests only" on private.support_requests;
create policy "own support requests: read" on private.support_requests
  for select
  using (auth.uid() = user_id);
create policy "own support requests: insert" on private.support_requests
  for insert
  with check (
    auth.uid() = user_id
    and company_id = (select company_id from public.profiles where id = auth.uid())
  );

-- A repeat within the attach window is attached to the open request rather than
-- becoming a second row: always recorded, never a second page.
alter table private.support_requests
  add column if not exists repeat_count integer not null default 0,
  add column if not exists last_repeat_at timestamptz;
alter table private.support_requests
  add constraint support_requests_repeat_count_nonneg check (repeat_count >= 0);

-- Serves the attach lookup (own open request in the last N minutes).
create index if not exists support_requests_user_open_idx
  on private.support_requests (user_id, created_at desc)
  where status = 'new';

-- One row per alert actually routed to a contact, for the hourly cap.
create table if not exists private.support_alert_log (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references private.support_requests (id) on delete cascade,
  company_id uuid not null references public.companies (id) on delete cascade,
  route text not null check (route in ('company', 'fallback')),
  kind text not null check (kind in ('initial', 'urgency_raised')),
  created_at timestamptz not null default now()
);
create index if not exists support_alert_log_company_recent_idx
  on private.support_alert_log (company_id, created_at desc);

-- Service role only. The init migration's default privileges would otherwise
-- hand `authenticated` select/insert/update on every new private table.
alter table private.support_alert_log enable row level security;
revoke all on private.support_alert_log from public, anon, authenticated;
grant all on private.support_alert_log to service_role;

-- Atomic attach-or-insert. Serialised per member with an advisory lock so a
-- double-tap or parallel flood can't create two rows (or two pages) at once.
-- Returns the request id, whether this submit was attached to an existing open
-- request, whether it raised that request's urgency, and the request's
-- (possibly raised) urgency.
create or replace function private.record_support_request(
  p_user_id uuid,
  p_company_id uuid,
  p_contact_display_name text,
  p_urgency public.support_urgency,
  p_contact_method text,
  p_attach_window_minutes integer default 10
)
returns table (request_id uuid, attached boolean, urgency_raised boolean, urgency public.support_urgency)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_open record;
  v_new_urgency public.support_urgency;
  v_id uuid;
begin
  if p_user_id is null or p_company_id is null or p_urgency is null then
    raise exception 'record_support_request: user, company and urgency are required'
      using errcode = 'invalid_parameter_value';
  end if;
  if p_attach_window_minutes is null or p_attach_window_minutes < 0 or p_attach_window_minutes > 60 then
    raise exception 'record_support_request: attach window must be 0..60 minutes'
      using errcode = 'invalid_parameter_value';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support_request:' || p_user_id::text, 0));

  select r.id, r.urgency
    into v_open
    from private.support_requests r
   where r.user_id = p_user_id
     and r.company_id = p_company_id
     and r.status = 'new'
     and r.created_at >= pg_catalog.now() - pg_catalog.make_interval(mins => p_attach_window_minutes)
   order by r.created_at desc
   limit 1
   for update;

  if found then
    v_new_urgency := greatest(v_open.urgency, p_urgency);
    update private.support_requests r
       set repeat_count = r.repeat_count + 1,
           last_repeat_at = pg_catalog.now(),
           urgency = v_new_urgency,
           contact_method = coalesce(nullif(pg_catalog.btrim(p_contact_method), ''), r.contact_method)
     where r.id = v_open.id;
    return query select v_open.id, true, v_new_urgency > v_open.urgency, v_new_urgency;
    return;
  end if;

  insert into private.support_requests (user_id, company_id, contact_display_name, urgency, contact_method)
  values (p_user_id, p_company_id, p_contact_display_name, p_urgency,
          nullif(pg_catalog.btrim(p_contact_method), ''))
  returning id into v_id;
  return query select v_id, false, false, p_urgency;
end;
$$;

revoke all on function private.record_support_request(uuid, uuid, text, public.support_urgency, text, integer)
  from public, anon, authenticated;
grant execute on function private.record_support_request(uuid, uuid, text, public.support_urgency, text, integer)
  to service_role;

-- Decide (and record) where one alert goes. Above p_limit_per_hour alerts to a
-- company's own contact in the last hour, the next goes to the NTITT fallback --
-- if one is configured; otherwise to the company contact anyway (never nobody).
-- Serialised per company so a parallel flood can't all read "under the cap".
create or replace function private.claim_support_alert_route(
  p_request_id uuid,
  p_company_id uuid,
  p_kind text,
  p_fallback_available boolean,
  p_limit_per_hour integer default 3
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recent integer;
  v_route text;
begin
  if p_request_id is null or p_company_id is null or p_kind not in ('initial', 'urgency_raised')
     or p_limit_per_hour is null or p_limit_per_hour < 1 then
    raise exception 'claim_support_alert_route: invalid arguments'
      using errcode = 'invalid_parameter_value';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support_alert_route:' || p_company_id::text, 0));

  select pg_catalog.count(*)::integer
    into v_recent
    from private.support_alert_log l
   where l.company_id = p_company_id
     and l.route = 'company'
     and l.created_at > pg_catalog.now() - interval '1 hour';

  v_route := case when v_recent >= p_limit_per_hour and coalesce(p_fallback_available, false)
                  then 'fallback' else 'company' end;

  insert into private.support_alert_log (request_id, company_id, route, kind)
  values (p_request_id, p_company_id, v_route, p_kind);

  return v_route;
end;
$$;

revoke all on function private.claim_support_alert_route(uuid, uuid, text, boolean, integer)
  from public, anon, authenticated;
grant execute on function private.claim_support_alert_route(uuid, uuid, text, boolean, integer)
  to service_role;


-- ----------------------------------------------------------------------------
-- L4 -- push subscription endpoints: https on a known browser push service.
-- ----------------------------------------------------------------------------
-- The dispatch cron POSTs (server-side, via web-push) to whatever endpoint a
-- member stored, and members can insert into push_subscriptions directly over
-- REST -- so without this a member could point our cron at internal or
-- third-party URLs (blind SSRF). Mirrors isAllowedPushEndpoint()
-- (src/lib/notifications/pushEndpoint.ts); both are pinned by the same cases.
--
-- Any existing row that fails the rule is unusable by definition (the app now
-- refuses to send to it) and is removed so the CHECK can be added; a genuine
-- browser simply re-subscribes. (Production had no push subscriptions when
-- this was written.)
delete from public.push_subscriptions
 where not (
   char_length(endpoint) <= 1024
   and endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/[!-~]*$'
 );

alter table public.push_subscriptions
  add constraint push_subscriptions_endpoint_allowed check (
    char_length(endpoint) <= 1024
    and endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)/[!-~]*$'
  ),
  add constraint push_subscriptions_keys_shape check (
    p256dh ~ '^[A-Za-z0-9_-]+={0,2}$' and char_length(p256dh) between 80 and 100
    and auth ~ '^[A-Za-z0-9_-]+={0,2}$' and char_length(auth) between 16 and 32
  );


-- ----------------------------------------------------------------------------
-- Supabase security advisors
-- ----------------------------------------------------------------------------
-- 0011 function_search_path_mutable: generate_anon_handle has no search_path.
-- It only calls built-ins (always resolved from pg_catalog), so '' is safe.
alter function public.generate_anon_handle(text) set search_path = '';

-- 0028/0029: trigger functions callable over /rest/v1/rpc. A trigger function
-- can't do anything useful when called directly, but it should not be in the
-- API surface at all, and EXECUTE is not needed for a trigger to fire (Postgres
-- checks it only at CREATE TRIGGER time). Revoke from PUBLIC and both API roles.
revoke all on function private.increment_support_count() from public, anon, authenticated;
revoke all on function public.enforce_shared_badge_ownership() from public, anon, authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;

-- 0028: company_headcount is still executable by anon. Earlier migrations
-- revoked it from PUBLIC, but Supabase's default privileges also give `anon` an
-- explicit grant on every new public function, which `from public` doesn't
-- touch. Members (authenticated) keep it -- the k-anon RLS policies call it.
revoke all on function public.company_headcount(uuid) from anon;
