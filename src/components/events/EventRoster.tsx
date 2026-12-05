"use client";

import { useState } from "react";
import { telUrl, whatsAppUrl } from "@/lib/phone/links";
import type { EventBookingWithIdentity } from "@/types/database";

function bookingName(b: EventBookingWithIdentity): string {
  if (b.user_id) return b.member?.display_name ?? "Member";
  return b.guest_name ?? b.guest_email ?? "Guest";
}

/**
 * A numbered roster of bookings (confirmed or waitlist), shared by the admin
 * Studio and the HR Workspace event editors. Members show their name; guests
 * show name + email.
 *
 * `showContact` (NTITT Admin HQ only) adds each attendee's mobile number under
 * their name, with tap-to-call and WhatsApp links -- or a flag when an older
 * booking has no number on file, so the team can chase it. The HR Workspace
 * never passes it, and its rows carry no numbers to show anyway.
 *
 * When `onRemove`/`onPromote` are passed (the organiser editors), each row gets
 * management controls: Remove (two-click confirm, since it's destructive) on any
 * row, and Promote on waitlist rows. Omitting the handlers renders a plain list.
 */
export function EventRosterList({
  rows,
  onRemove,
  onPromote,
  pendingId,
  showContact = false,
}: {
  rows: EventBookingWithIdentity[];
  /** Show mobile numbers + WhatsApp links (NTITT Admin HQ roster only). */
  showContact?: boolean;
  onRemove?: (bookingId: string) => void;
  onPromote?: (bookingId: string) => void;
  /** The booking currently being acted on, to disable its controls. */
  pendingId?: string | null;
}) {
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  if (rows.length === 0) return <p className="mt-2 text-sm text-muted">No one yet.</p>;
  const manageable = Boolean(onRemove || onPromote);

  return (
    <ol className="mt-2 divide-y divide-rule-hairline border-t border-rule-hairline">
      {rows.map((b, i) => {
        const pending = pendingId === b.id;
        const confirming = confirmingId === b.id;
        return (
          // flex-wrap + an 8rem floor on the name column (phones only): a row's
          // controls drop to their own right-aligned line instead of crushing
          // the name to nothing (or overflowing) on a narrow screen.
          <li key={b.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm sm:flex-nowrap">
            <span className="w-5 shrink-0 text-right text-[11px] font-semibold text-muted">{i + 1}</span>
            {showContact ? (
              <span className="min-w-0 flex-[1_1_8rem] sm:flex-1">
                <span className="block truncate font-semibold">{bookingName(b)}</span>
                {!b.user_id && b.guest_email && (
                  <span className="block truncate text-[11px] text-muted">{b.guest_email}</span>
                )}
                {b.contact_phone && b.contact_phone_display ? (
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px]">
                    <a
                      href={telUrl(b.contact_phone)}
                      className="-my-2 py-2 tabular-nums text-foreground/80 underline-offset-2 hover:underline"
                    >
                      {b.contact_phone_display}
                    </a>
                    <a
                      href={whatsAppUrl(b.contact_phone)}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`WhatsApp ${bookingName(b)}`}
                      className="-my-2 py-2 font-extrabold uppercase tracking-wide text-brand-accent-deep hover:underline"
                    >
                      WhatsApp ↗
                    </a>
                  </span>
                ) : (
                  <span className="mt-0.5 block text-[12px] font-semibold text-brand-accent-deep">
                    No mobile number on file
                  </span>
                )}
              </span>
            ) : (
              <span className="min-w-0 flex-[1_1_8rem] truncate font-semibold sm:flex-1">{bookingName(b)}</span>
            )}
            {b.user_id || showContact ? (
              <span className="shrink-0 text-[10px] font-extrabold uppercase tracking-wide text-muted">
                {b.user_id ? "Member" : "Guest"}
              </span>
            ) : (
              <span className="min-w-0 max-w-full truncate text-[11px] text-muted sm:max-w-none sm:shrink-0">
                {b.guest_email ?? "Guest"}
              </span>
            )}

            {manageable && (
              <span className="ml-auto flex shrink-0 items-center gap-1">
                {onPromote && (
                  <button
                    type="button"
                    onClick={() => onPromote(b.id)}
                    disabled={pending}
                    className="inline-flex min-h-[32px] pointer-coarse:min-h-10 items-center px-2 text-[11px] font-extrabold uppercase tracking-wide text-brand-accent-deep hover:underline disabled:opacity-40"
                  >
                    {pending ? "…" : "Promote"}
                  </button>
                )}
                {onRemove &&
                  (confirming ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmingId(null);
                          onRemove(b.id);
                        }}
                        disabled={pending}
                        className="inline-flex min-h-[32px] pointer-coarse:min-h-10 items-center px-2 text-[11px] font-extrabold uppercase tracking-wide text-brand-accent-deep hover:underline disabled:opacity-40"
                      >
                        {pending ? "…" : "Confirm"}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmingId(null)}
                        disabled={pending}
                        className="inline-flex min-h-[32px] pointer-coarse:min-h-10 items-center px-2 text-[11px] font-semibold uppercase tracking-wide text-muted hover:text-foreground disabled:opacity-40"
                      >
                        Keep
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingId(b.id)}
                      disabled={pending}
                      className="inline-flex min-h-[32px] pointer-coarse:min-h-10 items-center px-2 text-[11px] font-semibold uppercase tracking-wide text-muted hover:text-foreground disabled:opacity-40"
                    >
                      Remove
                    </button>
                  ))}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
