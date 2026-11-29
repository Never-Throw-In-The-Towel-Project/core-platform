-- ============================================================================
-- SECURITY (hardening): member booking functions are for signed-in members only.
-- ============================================================================
-- book_event() and cancel_my_booking() (20260817000000_events.sql) were granted
-- to `authenticated`, but Postgres also gives every new function EXECUTE to
-- PUBLIC, and Supabase's default privileges add an explicit grant to `anon`. So a
-- logged-out visitor holding the public anon key could call either over the
-- PostgREST RPC. Both refuse at once (auth.uid() is null -> 'not authenticated'),
-- so nothing was exposed -- but a SECURITY DEFINER function that writes bookings
-- should not be reachable by anon at all. Same lockdown the guest functions got
-- in 20260820000000 (revoke the default PUBLIC grant, grant only who needs it).
--
-- require_guest_booking_phone() (20261129150000) is a trigger function: it can
-- only run as the event_bookings trigger, and EXECUTE isn't checked when a
-- trigger fires, so revoking it changes no behaviour -- it just removes a
-- meaningless default grant.
--
-- service_role keeps EXECUTE on everything (server-side callers).
-- ============================================================================

revoke all on function public.book_event(uuid) from public, anon;
revoke all on function public.cancel_my_booking(uuid) from public, anon;
grant execute on function public.book_event(uuid) to authenticated, service_role;
grant execute on function public.cancel_my_booking(uuid) to authenticated, service_role;

revoke all on function public.require_guest_booking_phone() from public, anon, authenticated;
