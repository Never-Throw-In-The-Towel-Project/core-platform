-- ============================================================================
-- SECURITY (audit hardening): scope public.company_headcount() to authorized
-- callers.
-- ============================================================================
-- company_headcount(cid) is SECURITY DEFINER (it counts public.profiles, which is
-- otherwise self-read-only under RLS) and is granted to `authenticated`, which
-- makes it directly callable over PostgREST:
--
--     POST /rest/v1/rpc/company_headcount   { "cid": "<any company>" }
--
-- Any logged-in user -- public signup lands them in NTITT Direct as an employee --
-- could enumerate the world-readable companies.id list (that table is readable for
-- branding) and read EVERY partner company's exact enrolled-employee count: NTITT's
-- commercially sensitive client sizes, a cross-tenant read available nowhere else.
-- It returns only an integer (no names/PII), hence low severity, but it is a leak
-- and it is closed here.
--
-- The grant to `authenticated` must STAY: the k-anon floor (kanon_floor migration)
-- calls this function from the RLS read policies on the company_* aggregate tables,
-- evaluated as the querying hr_admin -- revoking EXECUTE would break that read with
-- "permission denied for function". So instead of revoking, the function now
-- returns a real count ONLY to:
--   * the service role (the day-90 impact-PDF / companyMeetsPrivacyFloor path), or
--   * an ntitt_admin, or
--   * the cid's OWN hr_admin  -- which is exactly the k-anon RLS case.
-- Every other caller gets 0, which (being < the floor of 5) is also the safe
-- answer for the floor. No RLS policy and no application path changes -- only the
-- function body. auth.uid()/auth.role() read the request's JWT claims and are
-- unaffected by SECURITY DEFINER, so the scoping follows the real caller.
create or replace function public.company_headcount(cid uuid)
returns integer
language sql
security definer
stable
set search_path = ''
as $$
  select count(*)::int
  from public.profiles
  where company_id = cid and role = 'employee'
    and (
      auth.role() = 'service_role'
      or exists (
        select 1 from public.profiles me
        where me.id = auth.uid()
          and (me.role = 'ntitt_admin'
               or (me.role = 'hr_admin' and me.company_id = cid))
      )
    )
$$;

-- CREATE OR REPLACE keeps existing privileges; re-affirmed here so the migration
-- is self-contained and the intent is explicit.
revoke all on function public.company_headcount(uuid) from public;
grant execute on function public.company_headcount(uuid) to authenticated, service_role;

comment on function public.company_headcount(uuid) is
  'Enrolled-employee count for a company, AUTHORIZATION-SCOPED: a real count only for the service role, an ntitt_admin, or the cid''s own hr_admin -- every other caller gets 0 (closes a cross-tenant headcount probe over the PostgREST RPC). Backs the k-anon floor (finding B1): the RLS read policies on the company_* aggregate tables require >= 5, and the impact PDF checks it in code. Keep the 5 in lockstep with MIN_COMPANY_GROUP_SIZE (src/lib/dashboard/aggregates.ts).';
