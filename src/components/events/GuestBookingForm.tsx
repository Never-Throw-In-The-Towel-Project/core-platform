"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { requestGuestBooking } from "@/lib/actions/events";
import { initialRoutineState } from "@/lib/actions/routineState";
import { TextField } from "@/components/ui/form";
import { phoneShapeError } from "@/lib/phone/shape";
import { TurnstileWidget, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/security/TurnstileWidget";

/** Must match GUEST_BOOKING_TURNSTILE_ACTION in lib/actions/events.ts. */
const TURNSTILE_ACTION = "guest_booking";

const BTN =
  "border-2 border-foreground px-6 py-3 text-sm font-extrabold uppercase tracking-wide text-foreground transition-colors hover:bg-foreground hover:text-background disabled:opacity-50";

type GuestErrors = { name?: string; email?: string; phone?: string };

function validateGuest(name: string, email: string, phone: string): GuestErrors {
  const errs: GuestErrors = {};
  if (!name.trim()) errs.name = "Add your name.";
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) errs.email = "Enter a valid email address.";
  const phoneError = phoneShapeError(phone);
  if (phoneError) errs.phone = phoneError;
  return errs;
}

/**
 * Book onto an event as a guest -- name, email and mobile number (mandatory to
 * attend: NTITT contacts attendees, sometimes on WhatsApp), no account. Submits to
 * requestGuestBooking, which emails a double opt-in confirm link (the seat is
 * only claimed once they click it). Controlled + client-validated so a slip
 * highlights the field instead of clearing what they typed.
 */
export function GuestBookingForm({ eventId, slug, isFull }: { eventId: string; slug: string; isFull: boolean }) {
  const [state, action, pending] = useActionState(requestGuestBooking, initialRoutineState);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [errors, setErrors] = useState<GuestErrors>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  // M5: Cloudflare Turnstile token (single-use; reset after every submit).
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);
  const turnstileRef = useRef<TurnstileHandle>(null);

  // A Turnstile token is single-use: once a submit has come back (success or
  // error), it has been spent server-side, so get a fresh challenge.
  useEffect(() => {
    if (state !== initialRoutineState) turnstileRef.current?.reset();
  }, [state]);

  // Clear on a successful request (adjust-state-during-render, not an effect).
  const [handled, setHandled] = useState(state);
  if (state !== handled) {
    setHandled(state);
    if (state.status === "success") {
      setName("");
      setEmail("");
      setPhone("");
      setErrors({});
      setSubmitAttempted(false);
    }
  }

  function revalidate(nextName: string, nextEmail: string, nextPhone: string) {
    if (submitAttempted) setErrors(validateGuest(nextName, nextEmail, nextPhone));
  }

  function handleSubmit() {
    setSubmitAttempted(true);
    const errs = validateGuest(name, email, phone);
    setErrors(errs);
    if (errs.name) {
      document.getElementById("guest-name")?.focus();
      return;
    }
    if (errs.email) {
      document.getElementById("guest-email")?.focus();
      return;
    }
    if (errs.phone) {
      document.getElementById("guest-phone")?.focus();
      return;
    }
    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      setCheckError("Please complete the quick check just above the button, or sign in to book.");
      return;
    }
    setCheckError(null);
    const fd = new FormData();
    fd.set("eventId", eventId);
    fd.set("slug", slug);
    fd.set("name", name.trim());
    fd.set("email", email.trim());
    fd.set("phone", phone.trim());
    if (turnstileToken) fd.set("cf-turnstile-response", turnstileToken);
    action(fd);
  }

  return (
    <div className="border border-rule-border p-5">
      <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-muted">Book as a guest</p>
      <p className="mt-1 text-sm text-muted">
        No account needed — we’ll email you to confirm{isFull ? " your waitlist place" : " your spot"}.
      </p>
      <form action={handleSubmit} noValidate className="mt-4 space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <TextField
            id="guest-name"
            label="Your name"
            value={name}
            error={errors.name}
            onChange={(e) => {
              setName(e.target.value);
              revalidate(e.target.value, email, phone);
            }}
            maxLength={100}
            autoComplete="name"
            autoCapitalize="words"
          />
          <TextField
            id="guest-email"
            label="Your email"
            type="email"
            value={email}
            error={errors.email}
            onChange={(e) => {
              setEmail(e.target.value);
              revalidate(name, e.target.value, phone);
            }}
            maxLength={200}
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <TextField
            id="guest-phone"
            label="Your mobile number"
            type="tel"
            inputMode="tel"
            value={phone}
            error={errors.phone}
            onChange={(e) => {
              setPhone(e.target.value);
              revalidate(name, email, e.target.value);
            }}
            maxLength={40}
            autoComplete="tel"
            placeholder="07400 123456"
            wrapClassName="sm:col-span-2"
            hint="Needed to attend — we use it only to contact you about this event (details and anything to bring), sometimes on WhatsApp. Not a UK number? Start with your country code."
          />
        </div>
        <TurnstileWidget
          ref={turnstileRef}
          action={TURNSTILE_ACTION}
          onToken={(t) => {
            setTurnstileToken(t);
            if (t) setCheckError(null);
          }}
        />
        {checkError && (
          <p role="alert" className="text-sm text-brand-accent-deep">
            {checkError}
          </p>
        )}
        <button type="submit" disabled={pending} className={`w-full sm:w-auto ${BTN}`}>
          {pending ? "…" : isFull ? "Join the waitlist" : "Book as guest"}
        </button>
      </form>
      {state.status === "error" && (
        <p role="alert" className="mt-2 text-sm text-brand-accent-deep">
          {state.message}
        </p>
      )}
      {state.status === "success" && (
        <p role="status" className="mt-2 text-sm font-semibold text-foreground">
          {state.message}
        </p>
      )}
    </div>
  );
}
