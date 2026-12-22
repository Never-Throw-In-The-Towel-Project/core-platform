-- ============================================================================
-- Rate limits for the public auth forms (login, sign-in link, signup, reset).
-- ============================================================================
-- Supabase Auth's own per-IP limits see the address of whatever calls it. Our
-- server actions call it from Vercel, so every visitor shares a few buckets:
-- one attacker isn't singled out, and can use up everybody's allowance. These
-- counters are keyed on the visitor instead.
--
-- Keys arrive already HMAC'd by the app (src/lib/security/authRateLimit.ts), so
-- no email or IP address is stored here. Rows are only useful until expires_at.
--
-- hit_auth_rate_limits() takes parallel arrays (key, limit, window) and stops at
-- the FIRST limit that is exceeded, without touching the ones after it. The app
-- lists the per-IP key first, so an address that is already blocked can't go on
-- using up a victim's per-email allowance. The fixed key order also means two
-- calls can't lock the same rows in opposite orders. Each count is one atomic
-- upsert, so parallel requests can't all read "under the limit".
--
-- service_role only, like the auth-hook replay guard.
-- ============================================================================
create table private.auth_rate_limits (
  key text primary key check (char_length(key) between 1 and 200),
  hits integer not null check (hits > 0),
  expires_at timestamptz not null
);

create index auth_rate_limits_expires_at_idx on private.auth_rate_limits (expires_at);

alter table private.auth_rate_limits enable row level security;

-- The init migration's default privileges grant select/insert/update on every
-- new private table to `authenticated`. This one is service-role only.
revoke all on private.auth_rate_limits from public, anon, authenticated;
grant all on private.auth_rate_limits to service_role;

comment on table private.auth_rate_limits is
  'Fixed-window attempt counters for the public auth forms. Keys are HMACs, never raw emails or IPs. service_role only.';

create or replace function public.hit_auth_rate_limits(
  p_keys text[],
  p_limits integer[],
  p_window_seconds integer[]
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_hits integer;
  v_window interval;
begin
  if p_keys is null or p_limits is null or p_window_seconds is null
     or cardinality(p_keys) not between 1 and 10
     or cardinality(p_limits) <> cardinality(p_keys)
     or cardinality(p_window_seconds) <> cardinality(p_keys)
     or array_position(p_keys, null) is not null
     or 1 > any (p_limits) or array_position(p_limits, null) is not null
     or 1 > any (p_window_seconds) or array_position(p_window_seconds, null) is not null
  then
    raise exception 'hit_auth_rate_limits: invalid arguments' using errcode = 'invalid_parameter_value';
  end if;

  -- Tidy a few expired rows per call. SKIP LOCKED: never wait on, or deadlock
  -- with, a row another request is counting.
  delete from private.auth_rate_limits
   where key in (
     select l.key from private.auth_rate_limits l
      where l.expires_at <= now()
      order by l.expires_at
      limit 100
      for update skip locked
   );

  for i in 1 .. cardinality(p_keys) loop
    v_window := make_interval(secs => p_window_seconds[i]);
    insert into private.auth_rate_limits as l (key, hits, expires_at)
    values (p_keys[i], 1, now() + v_window)
    on conflict (key) do update
      set hits = case when l.expires_at <= now() then 1 else least(l.hits + 1, 1000000) end,
          expires_at = case when l.expires_at <= now() then now() + v_window else l.expires_at end
    returning l.hits into v_hits;

    if v_hits > p_limits[i] then
      return false;
    end if;
  end loop;

  return true;
end;
$$;

comment on function public.hit_auth_rate_limits(text[], integer[], integer[]) is
  'Count one attempt against each key in order; false as soon as one is over its limit. service_role only.';

revoke execute on function public.hit_auth_rate_limits(text[], integer[], integer[]) from public, anon, authenticated;
grant execute on function public.hit_auth_rate_limits(text[], integer[], integer[]) to service_role;
