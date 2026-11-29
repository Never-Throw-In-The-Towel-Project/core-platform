"use client";

import { useActionState } from "react";
import { updatePhone } from "@/lib/actions/settings";
import { initialRoutineState } from "@/lib/actions/routineState";

/**
 * The member's contact number -- required to book onto an event. Shown on every
 * role's Settings page (anyone can book). `currentPhone` arrives pre-formatted
 * for reading (+44 7400 123456); whatever is typed is re-normalised server-side.
 * Mirrors TimezoneForm's styling.
 */
export function PhoneForm({ currentPhone }: { currentPhone: string | null }) {
  const [state, formAction, isPending] = useActionState(updatePhone, initialRoutineState);

  return (
    <form action={formAction} className="space-y-3 border border-rule-hairline p-4">
      <div>
        <label htmlFor="phone" className="text-sm font-medium">
          Mobile number
        </label>
        <p id="phone-settings-help" className="mt-1 text-xs text-muted">
          Required to book onto events. NTITT uses it only to contact you about events you’ve booked —
          details and anything you need to bring — sometimes on WhatsApp. It isn’t shown to other members
          or to your employer. Not a UK number? Start with your country code, e.g. +353.
        </p>
      </div>
      <input
        id="phone"
        name="phone"
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        defaultValue={currentPhone ?? ""}
        placeholder="07400 123456"
        maxLength={40}
        required
        aria-describedby="phone-settings-help"
        className="w-full border border-rule-border bg-transparent px-3 py-2.5 text-sm"
      />
      {state.status === "error" && (
        <p role="alert" className="text-sm text-brand-accent-deep">
          {state.message}
        </p>
      )}
      {state.status === "success" && (
        <p role="status" className="text-sm font-semibold text-foreground">
          Saved.
        </p>
      )}
      <button
        type="submit"
        disabled={isPending}
        className="bg-brand-accent px-4 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:opacity-50"
      >
        {isPending ? "Saving…" : "Save"}
      </button>
    </form>
  );
}
