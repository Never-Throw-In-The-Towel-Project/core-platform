import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import { formatPhoneForDisplay } from "@/lib/phone/normalize";
import type {
  EventRow,
  EventBooking,
  EventWithBooking,
  EventBookingStatus,
  EventBookingWithIdentity,
} from "@/types/database";

// Same convention as lib/challenges/queries.ts and lib/content/queries.ts: the
// caller passes whichever client it already holds. The PUBLIC marketing surface
// passes an ANON client (RLS returns only published GLOBAL events); the members'
// surface passes the SSR session client (RLS adds their own company's events);
// the admin surface passes the SSR session client of an ntitt_admin (RLS adds
// drafts + every company). All events columns are public-safe, so select("*").
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = SupabaseClient<any, any>;

function nowIso(): string {
  return new Date().toISOString();
}

// ---- PUBLIC (anon) surface -------------------------------------------------

/**
 * Upcoming, published, non-cancelled events for the logged-out marketing site.
 * Pass the anon client: RLS returns only GLOBAL (company_id null) events to the
 * anon role, so company-scoped events never appear publicly, on any host.
 */
export async function listPublicUpcomingEvents(anon: AnyClient): Promise<EventRow[]> {
  const { data } = await anon
    .from("events")
    .select("*")
    // Explicit `company_id is null`, not RLS alone: this query is also run for a
    // signed-in-but-not-onboarded user (treated as a visitor), whose authenticated
    // client would otherwise let RLS return their own company's events onto the
    // public surface. The public list is GLOBAL events only, on any client.
    .is("company_id", null)
    .eq("is_published", true)
    .is("cancelled_at", null)
    .gte("starts_at", nowIso())
    .order("starts_at", { ascending: true });
  return (data as EventRow[] | null) ?? [];
}

/** A single public event by slug (published GLOBAL only -- see listPublic note). */
export async function getPublicEventBySlug(anon: AnyClient, slug: string): Promise<EventRow | null> {
  const { data } = await anon
    .from("events")
    .select("*")
    .eq("slug", slug)
    .is("company_id", null)
    .eq("is_published", true)
    .maybeSingle();
  return (data as EventRow | null) ?? null;
}

// ---- MEMBER surface --------------------------------------------------------

/**
 * Upcoming published events visible to this member (global + their own company,
 * via RLS), each decorated with the member's OWN booking status. The booking read
 * is explicitly scoped to `userId` (`.eq("user_id", …)`), NOT left to RLS: an
 * hr_admin reads every booking for their company's events and an ntitt_admin reads
 * ALL bookings, so an RLS-only read would decorate a card with a colleague's (or
 * any) booking status instead of the viewer's own. A cancelled booking decorates
 * as null ("not booked"). Mirrors getEventBySlugForMember below.
 */
export async function listUpcomingEventsForMember(supabase: AnyClient, userId: string): Promise<EventWithBooking[]> {
  const { data: events } = await supabase
    .from("events")
    .select("*")
    .eq("is_published", true)
    .is("cancelled_at", null)
    .gte("starts_at", nowIso())
    .order("starts_at", { ascending: true });
  const rows = (events as EventRow[] | null) ?? [];
  if (rows.length === 0) return [];

  const { data: bookings } = await supabase
    .from("event_bookings")
    .select("event_id, status")
    .eq("user_id", userId)
    .in("event_id", rows.map((e) => e.id))
    .neq("status", "cancelled");

  const statusByEvent = new Map<string, EventBookingStatus>();
  for (const b of bookings ?? []) {
    const row = b as { event_id: string; status: EventBookingStatus };
    statusByEvent.set(row.event_id, row.status);
  }
  return rows.map((e) => ({ ...e, my_booking_status: statusByEvent.get(e.id) ?? null }));
}

/** A single event by slug for a member (RLS: global + own-company published), with their booking status. */
export async function getEventBySlugForMember(
  supabase: AnyClient,
  slug: string,
  userId: string
): Promise<EventWithBooking | null> {
  const { data } = await supabase.from("events").select("*").eq("slug", slug).maybeSingle();
  const event = (data as EventRow | null) ?? null;
  if (!event) return null;

  const { data: booking } = await supabase
    .from("event_bookings")
    .select("status")
    .eq("event_id", event.id)
    .eq("user_id", userId)
    .neq("status", "cancelled")
    .maybeSingle();
  return { ...event, my_booking_status: (booking as { status: EventBookingStatus } | null)?.status ?? null };
}

// ---- ADMIN (ntitt_admin) surface -------------------------------------------

/** Every event including drafts + cancelled, soonest-first. Call only after requireNtittAdmin(). */
export async function listAllEventsForAdmin(supabase: AnyClient): Promise<EventRow[]> {
  const { data } = await supabase.from("events").select("*").order("starts_at", { ascending: false });
  return (data as EventRow[] | null) ?? [];
}

/** A single event for the admin editor (any state). RLS: ntitt_admin sees all;
 *  hr_admin sees their own company's. */
export async function getEventForAdmin(supabase: AnyClient, id: string): Promise<EventRow | null> {
  const { data } = await supabase.from("events").select("*").eq("id", id).maybeSingle();
  return (data as EventRow | null) ?? null;
}

/** One company's own events (all states), soonest-first, for the HR Workspace.
 *  RLS lets an hr_admin read their own company's events incl. drafts. */
export async function listCompanyEvents(supabase: AnyClient, companyId: string): Promise<EventRow[]> {
  const { data } = await supabase
    .from("events")
    .select("*")
    .eq("company_id", companyId)
    .order("starts_at", { ascending: false });
  return (data as EventRow[] | null) ?? [];
}

/**
 * The attendee + waitlist roster for one event, oldest booking first. ntitt_admin
 * reads all bookings ("ntitt admins read all bookings"). Guest bookings carry
 * their own name; member names are resolved via the service-role client (profiles
 * is own-row-read only under RLS), selecting ONLY the columns the audience may
 * see -- the same narrowly-scoped, server-side pattern lib/community/queries.ts
 * uses to render post authors.
 *
 * `includeContact` is for the NTITT Admin HQ roster ONLY (call after
 * requireNtittAdmin()): members show their real name (full_name -- "admins
 * always see your real name"), and every row carries its contact number
 * (profiles.phone for a member, guest_phone for a guest) so the team can reach
 * attendees, including over WhatsApp. Without it (the HR Workspace roster), the
 * member's display_name is shown as before and NO phone is read or returned --
 * guest_phone is blanked too -- because employers never see staff numbers.
 */
export async function listBookingsForEvent(
  supabase: AnyClient,
  eventId: string,
  { includeContact = false }: { includeContact?: boolean } = {}
): Promise<EventBookingWithIdentity[]> {
  // Paged (finding E6/E7): a large event's roster can exceed the 1000-row cap,
  // which would silently drop attendees from the admin roster view. `created_at`
  // isn't unique, so `id` is the paging tiebreaker that keeps a total order
  // while preserving the booking-order the caller renders.
  const bookings = await fetchAllRows<EventBooking>((from, to) =>
    supabase
      .from("event_bookings")
      .select("*")
      .eq("event_id", eventId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  );
  if (bookings.length === 0) return [];

  const memberIds = Array.from(
    new Set(bookings.filter((b) => b.user_id).map((b) => b.user_id as string))
  );
  const nameById = new Map<string, string>();
  const phoneById = new Map<string, string>();
  if (memberIds.length > 0) {
    const admin = createAdminClient();
    if (includeContact) {
      const profs = await fetchAllRows<{
        id: string;
        display_name: string;
        full_name: string | null;
        phone: string | null;
      }>((from, to) =>
        admin
          .from("profiles")
          .select("id, display_name, full_name, phone")
          .in("id", memberIds)
          .order("id", { ascending: true })
          .range(from, to)
      );
      for (const row of profs) {
        nameById.set(row.id, row.full_name?.trim() || row.display_name);
        if (row.phone) phoneById.set(row.id, row.phone);
      }
    } else {
      const profs = await fetchAllRows<{ id: string; display_name: string }>((from, to) =>
        admin.from("profiles").select("id, display_name").in("id", memberIds).order("id", { ascending: true }).range(from, to)
      );
      for (const row of profs) {
        nameById.set(row.id, row.display_name);
      }
    }
  }

  return bookings.map((b) => {
    const contactPhone = includeContact
      ? b.user_id
        ? phoneById.get(b.user_id) ?? null
        : b.guest_phone ?? null
      : null;
    return {
      ...b,
      guest_phone: includeContact ? b.guest_phone ?? null : null,
      member: b.user_id ? { display_name: nameById.get(b.user_id) ?? "Member" } : null,
      contact_phone: contactPhone,
      contact_phone_display: contactPhone ? formatPhoneForDisplay(contactPhone) : null,
    };
  });
}
