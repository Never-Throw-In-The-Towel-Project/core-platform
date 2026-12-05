import { notFound } from "next/navigation";
import Link from "next/link";
import { requireHrAdmin } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { getEventForAdmin, listBookingsForEvent } from "@/lib/events/queries";
import { EventStudioForm } from "@/components/admin/EventStudioForm";
import { EventAdminControls } from "@/components/admin/EventAdminControls";
import { EventRosterPanel } from "@/components/events/EventRosterPanel";
import { eventStatus, EventStatusBadge } from "@/components/events/EventStatusBadge";
import { formatEventWhen } from "@/lib/events/format";
import type { EventRow, EventBookingWithIdentity } from "@/types/database";

const SECTION_HEADING = "border-b-2 border-foreground pb-2 text-[11px] font-extrabold uppercase tracking-[0.16em]";

/** One company event's editor for HR: publish/cancel/delete, the roster, and an
 *  edit form. RLS returns the event only if it belongs to this admin's company. */
export default async function WorkspaceEventEditorPage({ params }: { params: Promise<{ id: string }> }) {
  const profile = await requireHrAdmin();
  const { id } = await params;

  let event: EventRow | null = null;
  let bookings: EventBookingWithIdentity[] = [];
  try {
    const supabase = await createClient();
    event = await getEventForAdmin(supabase, id);
    if (event) bookings = await listBookingsForEvent(supabase, id);
  } catch {
    event = null;
  }
  // RLS lets an hr_admin READ published global events too (public read policy),
  // so scope the editor to their OWN company -- a global/other-company id 404s
  // rather than rendering an editor whose buttons would all no-op.
  if (!event || event.company_id !== profile.company_id) notFound();

  const confirmed = bookings.filter((b) => b.status === "confirmed");
  const waitlisted = bookings.filter((b) => b.status === "waitlisted");

  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:px-6">
      <Link
        href="/workspace/events"
        className="-my-2 inline-block py-2 text-[11px] font-extrabold uppercase tracking-[0.16em] text-brand-accent-deep hover:underline"
      >
        ← Your events
      </Link>

      <div className="mt-4 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-extrabold tracking-tight">{event.title}</h1>
          <p className="mt-1 text-sm text-muted">
            {formatEventWhen(event.starts_at, event.ends_at)}
            {event.location_name ? ` · ${event.location_name}` : ""}
          </p>
        </div>
        <EventStatusBadge status={eventStatus(event, new Date().getTime())} />
      </div>
      <p className="mt-2">
        <Link
          href={`/events/${event.slug}`}
          className="-my-2 inline-block py-2 text-xs font-semibold text-muted underline underline-offset-2 hover:text-foreground"
        >
          Preview member view →
        </Link>
      </p>

      <div className="mt-6">
        <EventAdminControls
          eventId={event.id}
          isPublished={event.is_published}
          isCancelled={Boolean(event.cancelled_at)}
          bookingCount={bookings.length}
          backHref="/workspace/events"
        />
      </div>

      <section className="mt-10">
        <h2 className={SECTION_HEADING}>Bookings</h2>
        <div className="mt-4">
          <EventRosterPanel
            eventId={event.id}
            confirmed={confirmed}
            waitlisted={waitlisted}
            capacity={event.capacity}
          />
        </div>
      </section>

      <section className="mt-12">
        <h2 className={SECTION_HEADING}>Edit event</h2>
        <div className="mt-5">
          <EventStudioForm event={event} />
        </div>
      </section>
    </main>
  );
}
