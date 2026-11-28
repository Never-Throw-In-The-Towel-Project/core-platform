-- ============================================================================
-- COMPANY SUBSCRIPTIONS — Phase 2 (B2B) schema.
-- ============================================================================
-- Employer-paid licensing for partner companies. One row per company holds the
-- agreed commercial terms + the Stripe mapping; the entitlement resolver reads
-- it to decide whether a partner company's EMPLOYEES get full access. See
-- docs/SUBSCRIPTIONS_PLAN.md (Phase 2). Decisions locked with the product owner:
--
--   * collection_method — HQ picks 'card' or 'invoice' per company.
--   * seats             — a FIXED agreed count HQ sets (not auto-counted).
--   * per_head_price_pence + interval — free-form per company (sliding, HQ-set);
--     the charge is seats * per_head_price_pence per interval.
--   * HQ-managed: ALL writes are service-role (the Admin Centre surface + the
--     Stripe webhook). An hr_admin may READ only their own company's status.
--   * Fail-closed: a partner company with no ACTIVE row → its employees are
--     Freemium. 'comp' is HQ's deliberate free grant (pilot / grandfathered).
--   * Lapse → 30-day grace (grace_until), then Freemium — computed LIVE by the
--     resolver (now() < grace_until keeps access), so no cron drives the drop.
--
-- SECURITY MODEL (mirrors Phase 1 subscriptions): grant ONLY select, enable RLS,
-- and define ONLY a select policy (hr_admin, own company). With no write policy,
-- RLS denies every member write regardless of any default grant. Employees get
-- no RLS read at all — the resolver reads this table with the SERVICE-ROLE
-- client, so a company's billing terms stay invisible to its members.
-- ============================================================================

create table public.company_subscriptions (
  company_id uuid primary key references public.companies (id) on delete cascade,
  -- How HQ bills this company. 'invoice' = Stripe send-invoice (bank transfer /
  -- card on the invoice); 'card' = a Stripe card subscription (Checkout/Portal).
  collection_method text not null,
  -- The agreed seat count (fixed; HQ sets it, not auto-counted from headcount).
  seats integer not null,
  -- Per-head price in pence + cadence; charge = seats * per_head_price_pence.
  per_head_price_pence integer not null,
  interval text not null,
  -- Stripe mapping. Null until HQ creates the Stripe objects for this company.
  stripe_customer_id text unique,
  stripe_subscription_id text unique,
  -- Lifecycle. Stripe's own statuses, plus 'comp' = HQ's deliberate free grant.
  status text not null,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  -- Set to now() + 30 days on a lapse (past_due / cancelled). The resolver keeps
  -- the company's employees on full access while now() < grace_until, then drops
  -- them to Freemium — so the grace is enforced live, with no cron.
  grace_until timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_subscriptions_method_chk check (collection_method in ('card', 'invoice')),
  constraint company_subscriptions_interval_chk check (interval in ('month', 'year')),
  constraint company_subscriptions_seats_chk check (seats > 0),
  constraint company_subscriptions_price_chk check (per_head_price_pence >= 0),
  constraint company_subscriptions_status_chk check (
    status in ('active', 'trialing', 'past_due', 'canceled', 'incomplete', 'incomplete_expired', 'unpaid', 'paused', 'comp')
  ),
  -- The DIRECT company is the B2C bucket — its members are billed individually
  -- via public.subscriptions and must NEVER have a company-level licence here.
  constraint company_subscriptions_not_direct_chk
    check (company_id <> '00000000-0000-0000-0000-000000000001')
);

grant select on public.company_subscriptions to authenticated;
alter table public.company_subscriptions enable row level security;

-- An hr_admin may read ONLY their own company's licence (the read-only "your
-- licence" card in the workspace). Employees get no read — the resolver uses the
-- service-role client. No insert/update/delete policy ⇒ all writes service-role.
create policy "own company subscription read (hr_admin)"
  on public.company_subscriptions for select
  using (
    exists (
      select 1 from public.profiles p
      where p.id = auth.uid()
        and p.role = 'hr_admin'
        and p.company_id = company_subscriptions.company_id
    )
  );

-- The webhook reconciles by the Stripe ids (nullable until HQ creates the sub).
create index company_subscriptions_stripe_sub_idx
  on public.company_subscriptions (stripe_subscription_id)
  where stripe_subscription_id is not null;
create index company_subscriptions_stripe_cust_idx
  on public.company_subscriptions (stripe_customer_id)
  where stripe_customer_id is not null;
