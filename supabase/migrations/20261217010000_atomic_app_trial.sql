-- ============================================================================
-- Atomic app-trial grant (security recon L1).
-- ============================================================================
-- startAppTrial (src/lib/billing/trial.ts) READ the member's subscription to
-- check eligibility, then later UPSERTed the trial row (onConflict user_id) --
-- two separate round-trips. If the Stripe webhook wrote a paid subscription in
-- between (the member finishing Checkout while the launch grandfather job ran,
-- or while they clicked "Start trial"), the trial upsert REPLACED the paid row
-- with a 7-day app_trial: a paying member silently lost their entitlement record
-- until Stripe's next event, possibly a month later.
--
-- This function does the whole grant in ONE transaction:
--   * a per-member advisory lock serialises concurrent grants for that member;
--   * eligibility is re-checked inside the lock (one trial ever; never on top of
--     a Stripe subscription);
--   * the trial row is INSERTed with ON CONFLICT DO NOTHING, so it can never
--     overwrite any existing row -- if the webhook got there first, the insert
--     is a no-op and we report already_subscribed;
--   * the one-trial guard (billing_customers.trial_started_at) is claimed in the
--     same transaction, so the two writes can no longer half-succeed.
-- The webhook's own upsert still (correctly) replaces a trial row on conversion.
--
-- service_role only: members never call it (the server action and the
-- grandfather job call it with the service-role client after their own role /
-- company eligibility checks).
-- ============================================================================
create or replace function public.start_app_trial(p_user_id uuid, p_trial_end timestamptz)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_trial_started timestamptz;
  v_source text;
  v_inserted int;
begin
  if p_user_id is null or p_trial_end is null or p_trial_end <= now() then
    raise exception 'start_app_trial: invalid arguments' using errcode = 'invalid_parameter_value';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('ntitt.start_app_trial:' || p_user_id::text, 0));

  select bc.trial_started_at into v_trial_started
    from public.billing_customers bc where bc.user_id = p_user_id;
  if v_trial_started is not null then
    return 'already_used';
  end if;

  select s.source into v_source
    from public.subscriptions s where s.user_id = p_user_id;
  if v_source = 'stripe' then
    return 'already_subscribed';
  elsif v_source = 'app_trial' then
    return 'already_used';
  end if;

  insert into public.subscriptions (user_id, source, status, tier, trial_end, updated_at)
  values (p_user_id, 'app_trial', 'trialing', 'pro', p_trial_end, now())
  on conflict (user_id) do nothing;
  get diagnostics v_inserted = row_count;
  if v_inserted = 0 then
    -- A row appeared since the check above (the Stripe webhook won the race):
    -- never overwrite it.
    return 'already_subscribed';
  end if;

  insert into public.billing_customers (user_id, trial_started_at, updated_at)
  values (p_user_id, now(), now())
  on conflict (user_id) do update
    set trial_started_at = coalesce(public.billing_customers.trial_started_at, excluded.trial_started_at),
        updated_at = now();

  return 'ok';
end;
$$;

comment on function public.start_app_trial(uuid, timestamptz) is
  'Atomically grant the one-ever no-card app trial; never overwrites an existing (e.g. Stripe) subscription row. Returns ok | already_used | already_subscribed. service_role only (security recon L1).';

revoke execute on function public.start_app_trial(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.start_app_trial(uuid, timestamptz) to service_role;
