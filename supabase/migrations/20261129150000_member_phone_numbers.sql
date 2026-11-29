-- ============================================================================
-- Phone numbers: collected at signup, MANDATORY to book onto an event.
-- ============================================================================
-- NTITT contacts event attendees directly -- occasionally over WhatsApp -- with
-- event information and kit requirements ("bring a mat", "wear trainers"). That
-- makes a working phone number a condition of attending, so:
--
--   1. profiles.phone      -- the member's own number (E.164, e.g. +447700900123).
--                             Captured on the signup form; editable in Settings;
--                             members who predate this (or were invited by their
--                             company and never saw the signup form) add it when
--                             they first book, or in Settings.
--   2. event_bookings.guest_phone
--                          -- a GUEST booker's number (no account, so it lives on
--                             the booking, next to guest_name / guest_email).
--   3. book_event() refuses a member with no phone on file, so the requirement
--      is enforced at the database, not just in the UI (the function is directly
--      callable by any authenticated session).
--   4. A trigger refuses any NEW guest booking without a phone. Existing guest
--      rows from before this migration are left alone (an insert/update-to-null
--      trigger, not a table CHECK), so a pre-existing pending booking can still
--      be confirmed or cancelled.
--
-- Format: the app normalises every number to E.164 with libphonenumber-js
-- (src/lib/phone/normalize.ts) before writing; the CHECKs below are the
-- database-side backstop so a direct API write can't store free text.
--
-- PRIVACY: profiles stays own-row SELECT only (init schema) -- no other member
-- and no hr_admin can read another person's number through the session client.
-- Only the service-role server code that builds the NTITT admin attendee list
-- reads it (src/lib/events/queries.ts, src/lib/actions/events.ts). guest_phone
-- inherits event_bookings' RLS: own-row for members, ntitt_admin for the roster,
-- never anon -- and guest bookings exist only on GLOBAL events, which hr_admins
-- don't organise.
--
-- Additive; no destructive change, no table added.
-- ============================================================================

-- ---- 1. profiles.phone ------------------------------------------------------
alter table public.profiles
  add column if not exists phone text;

alter table public.profiles
  drop constraint if exists profiles_phone_e164_chk;
alter table public.profiles
  add constraint profiles_phone_e164_chk
  check (phone is null or phone ~ '^\+[1-9][0-9]{6,14}$');

comment on column public.profiles.phone is
  'Member''s contact number in E.164 (+447700900123). Required to book an event (book_event enforces it); used by NTITT to contact attendees, including via WhatsApp. Own-row readable only; NTITT admins see it on event attendee lists via the service role.';

-- Member-writable through their own session (Settings, and the inline prompt on
-- an event page). profiles has column-level UPDATE grants
-- (20260814100000_lock_profile_privilege_columns): a new column needs its own
-- grant or the write silently fails. role / company_id stay excluded.
grant update (phone) on public.profiles to authenticated;


-- ---- 2. event_bookings.guest_phone -----------------------------------------
alter table public.event_bookings
  add column if not exists guest_phone text;

alter table public.event_bookings
  drop constraint if exists event_bookings_guest_phone_e164_chk;
alter table public.event_bookings
  add constraint event_bookings_guest_phone_e164_chk
  check (guest_phone is null or guest_phone ~ '^\+[1-9][0-9]{6,14}$');

comment on column public.event_bookings.guest_phone is
  'Guest booker''s contact number in E.164. Required on every guest booking created from 20261129150000 on (trigger event_bookings_require_guest_phone). Member bookings leave this null -- their number lives on profiles.phone.';


-- ---- 3. A new guest booking must carry a phone ------------------------------
-- Insert: a guest row (no user_id) without a phone is refused.
-- Update: a guest row's phone can't be cleared once set.
-- A pre-migration guest row (phone null) can still have its status changed --
-- confirm/cancel/promote never touch guest_phone, so OLD and NEW are both null
-- and the update passes.
create or replace function public.require_guest_booking_phone()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.user_id is null and new.guest_phone is null
     and (tg_op = 'INSERT' or old.guest_phone is not null) then
    raise exception 'guest phone number required' using errcode = '23502';
  end if;
  return new;
end;
$$;

drop trigger if exists event_bookings_require_guest_phone on public.event_bookings;
create trigger event_bookings_require_guest_phone
  before insert or update on public.event_bookings
  for each row execute function public.require_guest_booking_phone();


-- ---- 4. book_event(): a member must have a phone on file --------------------
-- Identical to 20260821000000_event_reconcile_and_past_guard.sql's definition,
-- plus the phone check right after the auth check. Raised as P0001 with a
-- distinct message so the server action can tell "add your number" apart from
-- "not bookable". CREATE OR REPLACE keeps the existing EXECUTE grant
-- (authenticated) from 20260817000000_events.sql.
create or replace function public.book_event(p_event_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_ev public.events%rowtype;
  v_member_company uuid;
  v_confirmed int;
  v_status text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '28000';
  end if;

  -- A phone number is mandatory to attend: NTITT contacts attendees (including
  -- via WhatsApp) with event information and kit requirements.
  if not exists (
    select 1 from public.profiles p where p.id = v_uid and p.phone is not null
  ) then
    raise exception 'phone number required' using errcode = 'P0001';
  end if;

  -- Lock the event row: serialises concurrent bookings competing for the cap.
  select * into v_ev from public.events where id = p_event_id for update;
  if not found then
    raise exception 'event not found' using errcode = 'P0002';
  end if;
  if not v_ev.is_published or v_ev.cancelled_at is not null then
    raise exception 'event not bookable' using errcode = 'P0001';
  end if;
  -- Past-event guard (parity with requestGuestBooking): can't book or waitlist an
  -- event that has already started.
  if v_ev.starts_at < now() then
    raise exception 'event has already started' using errcode = 'P0001';
  end if;

  -- Company-scoped events are bookable only by that company's members.
  if v_ev.company_id is not null then
    select p.company_id into v_member_company from public.profiles p where p.id = v_uid;
    if v_member_company is distinct from v_ev.company_id then
      raise exception 'event not bookable' using errcode = 'P0001';
    end if;
  end if;

  -- Count confirmed bookings held by OTHER members; the caller's own seat (if any)
  -- doesn't count against them, so re-booking never bumps someone to the waitlist.
  select count(*) into v_confirmed
    from public.event_bookings
    where event_id = p_event_id and status = 'confirmed' and user_id is distinct from v_uid;

  if v_ev.capacity is null or v_confirmed < v_ev.capacity then
    v_status := 'confirmed';
  else
    v_status := 'waitlisted';
  end if;

  insert into public.event_bookings (event_id, user_id, status)
    values (p_event_id, v_uid, v_status)
  on conflict (event_id, user_id) where user_id is not null
    do update set status = excluded.status, updated_at = now();

  update public.events
    set confirmed_count = (
      select count(*) from public.event_bookings
      where event_id = p_event_id and status = 'confirmed'
    )
    where id = p_event_id;

  return v_status;
end;
$$;
