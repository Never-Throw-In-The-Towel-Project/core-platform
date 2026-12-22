-- ============================================================================
-- Auth "Send Email" hook replay guard (security remediation, Wave 4).
-- ============================================================================
-- /api/auth/send-email verifies the Standard Webhooks signature and rejects a
-- timestamp more than 5 minutes from now. Inside that window a captured request
-- could be replayed verbatim and would pass both checks, re-sending the auth
-- email. Standard Webhooks' answer is to remember each `webhook-id` and refuse a
-- second delivery of the same one.
--
-- How long to remember: a request is accepted while |now - timestamp| <= 5 min,
-- so one stamped up to 5 min in the future stays replayable until 10 min after
-- it first arrives. Keeping ids for 10 minutes therefore covers the whole window;
-- anything older is rejected by the timestamp check on its own.
--
-- claim_auth_hook_webhook_id() prunes expired ids and claims this one in a
-- single statement pair inside one transaction; the primary key makes the claim
-- atomic, so two concurrent deliveries of the same id can't both win.
-- release_auth_hook_webhook_id() frees a claim when sending fails, so a genuine
-- retry of the same delivery (Standard Webhooks retries reuse the id) still
-- works.
--
-- service_role only: the table has RLS on and no policies, members have no
-- grants on it, and only service_role may execute the functions.
-- ============================================================================
create table private.auth_hook_webhook_ids (
  webhook_id text primary key check (char_length(webhook_id) between 1 and 256),
  received_at timestamptz not null default now()
);

create index auth_hook_webhook_ids_received_at_idx on private.auth_hook_webhook_ids (received_at);

alter table private.auth_hook_webhook_ids enable row level security;

-- The init migration's default privileges grant select/insert/update on every
-- new private table to `authenticated`. This one is service-role only.
revoke all on private.auth_hook_webhook_ids from public, anon, authenticated;
grant all on private.auth_hook_webhook_ids to service_role;

comment on table private.auth_hook_webhook_ids is
  'Auth Send Email hook webhook-ids seen in the last 10 minutes (replay guard). service_role only.';

create or replace function public.claim_auth_hook_webhook_id(p_webhook_id text)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_inserted int;
begin
  if p_webhook_id is null or char_length(p_webhook_id) not between 1 and 256 then
    raise exception 'claim_auth_hook_webhook_id: invalid webhook id' using errcode = 'invalid_parameter_value';
  end if;

  delete from private.auth_hook_webhook_ids where received_at < now() - interval '10 minutes';

  insert into private.auth_hook_webhook_ids (webhook_id) values (p_webhook_id)
  on conflict (webhook_id) do nothing;
  get diagnostics v_inserted = row_count;
  return v_inserted = 1;
end;
$$;

comment on function public.claim_auth_hook_webhook_id(text) is
  'Claim an auth-hook webhook-id: true the first time it is seen within 10 minutes, false for a replay. service_role only.';

create or replace function public.release_auth_hook_webhook_id(p_webhook_id text)
returns void
language sql
security invoker
set search_path = ''
as $$
  delete from private.auth_hook_webhook_ids where webhook_id = p_webhook_id;
$$;

comment on function public.release_auth_hook_webhook_id(text) is
  'Release a claimed auth-hook webhook-id after a failed send, so a retry of the same delivery can proceed. service_role only.';

revoke execute on function public.claim_auth_hook_webhook_id(text) from public, anon, authenticated;
revoke execute on function public.release_auth_hook_webhook_id(text) from public, anon, authenticated;
grant execute on function public.claim_auth_hook_webhook_id(text) to service_role;
grant execute on function public.release_auth_hook_webhook_id(text) to service_role;
