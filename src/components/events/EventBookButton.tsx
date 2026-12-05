"use client";

import { useActionState, useState } from "react";
import { bookEvent, cancelBooking } from "@/lib/actions/events";
import { initialRoutineState } from "@/lib/actions/routineState";
import { phoneShapeError } from "@/lib/phone/shape";
import { TextField } from "@/components/ui/form";
import type { EventBookingStatus } from "@/types/database";

const PRIMARY =
  "bg-brand-accent px-6 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-opacity hover:opacity-90 disabled:opacity-50";
const OUTLINE =
  "border-2 border-foreground px-6 py-3 text-sm font-extrabold uppercase tracking-wide text-foreground transition-colors hover:bg-foreground hover:text-background disabled:opacity-50";

/**
 * The member book / cancel control. Booking always goes through the server
 * action -> book_event() function, so capacity + waitlist are enforced server
 * side; this component only reflects the caller's current status and reports the
 * outcome message. Hidden entirely when the event isn't bookable (cancelled or
 * already passed) -- the page renders a plain status line instead.
 *
 * A mobile number is mandatory to book. A member with none on file (`hasPhone`
 * false -- they predate signup collecting it, or were invited by their company)
 * gets a phone field above the button; bookEvent saves it to their profile and
 * books them in one go. Controlled, so a typo survives the error round-trip
 * (React resets an uncontrolled form after its action runs).
 */
export function EventBookButton({
  eventId,
  slug,
  myStatus,
  isFull,
  hasPhone,
}: {
  eventId: string;
  slug: string;
  myStatus: EventBookingStatus | null;
  isFull: boolean;
  hasPhone: boolean;
}) {
  const [bookState, bookAction, bookPending] = useActionState(bookEvent, initialRoutineState);
  const [cancelState, cancelAction, cancelPending] = useActionState(cancelBooking, initialRoutineState);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);

  function submitBooking(formData: FormData) {
    if (!hasPhone) {
      const shape = phoneShapeError(phone);
      if (shape) {
        setPhoneError(shape);
        document.getElementById("book-phone")?.focus();
        return;
      }
      setPhoneError(null);
      formData.set("phone", phone.trim());
    }
    bookAction(formData);
  }

  const booked = myStatus === "confirmed" || myStatus === "waitlisted";
  const message =
    bookState.status !== "idle"
      ? bookState.message
      : cancelState.status !== "idle"
        ? cancelState.message
        : null;
  const messageIsError = bookState.status === "error" || cancelState.status === "error";

  return (
    <div className="space-y-3">
      {booked ? (
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={
              "inline-flex items-center gap-2 border px-3 py-1.5 text-xs font-extrabold uppercase tracking-wide " +
              (myStatus === "confirmed"
                ? "border-foreground text-foreground"
                : "border-rule-border text-muted")
            }
          >
            {myStatus === "confirmed" ? "You’re booked in" : "On the waitlist"}
          </span>
          <form action={cancelAction}>
            <input type="hidden" name="eventId" value={eventId} />
            <input type="hidden" name="slug" value={slug} />
            <button type="submit" disabled={cancelPending} className={OUTLINE}>
              {cancelPending ? "…" : myStatus === "confirmed" ? "Cancel booking" : "Leave waitlist"}
            </button>
          </form>
        </div>
      ) : (
        <form action={submitBooking} noValidate className="space-y-3">
          <input type="hidden" name="eventId" value={eventId} />
          <input type="hidden" name="slug" value={slug} />
          {!hasPhone && (
            <TextField
              id="book-phone"
              label="Your mobile number"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={phone}
              error={phoneError ?? undefined}
              onChange={(e) => {
                setPhone(e.target.value);
                if (phoneError) setPhoneError(phoneShapeError(e.target.value));
              }}
              placeholder="07400 123456"
              maxLength={40}
              wrapClassName="max-w-sm"
              hint="Needed to attend. We’ll use it only to contact you about events you book — details and anything to bring — sometimes on WhatsApp. It’s saved to your profile (change it any time in Settings). Not a UK number? Start with your country code."
            />
          )}
          <button type="submit" disabled={bookPending} className={`w-full sm:w-auto ${PRIMARY}`}>
            {bookPending ? "…" : isFull ? "Join the waitlist" : "Book your spot"}
          </button>
        </form>
      )}
      {message && (
        <p
          className={"text-sm " + (messageIsError ? "text-brand-accent-deep" : "font-semibold text-foreground")}
          role="status"
        >
          {message}
        </p>
      )}
    </div>
  );
}
