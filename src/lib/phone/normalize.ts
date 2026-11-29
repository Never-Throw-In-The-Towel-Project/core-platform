// Phone-number parsing for member + guest contact numbers. PURE (no DB, no
// "server-only") so it's unit-testable, but only imported by server code: the
// "max" metadata is the accurate set (it validates against each country's real
// number ranges, not just lengths) and is too heavy to ship to the browser. The
// forms do a light shape check client-side (./shape.ts) and this is the
// authority, exactly like the email fields (lax client regex, z.email() server).
//
// Every stored number is E.164 (+447400123456): one canonical form so the same
// person typed as "07400 123456" and "+44 7400 123456" is the same number, the
// DB CHECK (20261129150000) can verify it, and a WhatsApp link can be built
// from it directly.

import { parsePhoneNumberFromString, type NumberType } from "libphonenumber-js/max";

/** NTITT is UK-based: a number typed without a country code is read as UK. */
export const DEFAULT_PHONE_COUNTRY = "GB" as const;

export type PhoneResult = { ok: true; e164: string } | { ok: false; message: string };

export const PHONE_REQUIRED_MESSAGE = "Enter your mobile number.";
export const PHONE_INVALID_MESSAGE =
  "Enter a valid mobile number. If it isn’t a UK number, start with the country code (e.g. +353…).";
export const PHONE_NOT_MOBILE_MESSAGE =
  "Please use a mobile number — we use it to send event details, sometimes on WhatsApp.";

// Number types that can never receive a WhatsApp / text message. Anything else
// is accepted -- including FIXED_LINE_OR_MOBILE (e.g. US/CA numbers, where the
// ranges overlap) and an undetermined type -- so a real mobile is never refused.
const NON_MOBILE_TYPES: ReadonlySet<NumberType> = new Set<NumberType>([
  "FIXED_LINE",
  "TOLL_FREE",
  "PREMIUM_RATE",
  "SHARED_COST",
  "UAN",
  "VOICEMAIL",
  "PAGER",
]);

/**
 * Parse a typed phone number into E.164, or explain what's wrong.
 * Accepts the usual ways people write a number: spaces, dashes, brackets, a
 * leading 0 (UK national), +44, or the 00 international prefix.
 */
export function normalizePhone(input: unknown): PhoneResult {
  if (typeof input !== "string" || !input.trim()) {
    return { ok: false, message: PHONE_REQUIRED_MESSAGE };
  }
  // Generous bound before parsing: a real number is never this long, and it
  // keeps an abusive payload away from the parser.
  if (input.length > 40) return { ok: false, message: PHONE_INVALID_MESSAGE };

  // "0044 7700 900123" -> "+44 7700 900123" (libphonenumber reads 00 as the
  // international prefix only for some default countries; make it explicit).
  const typed = input.trim().replace(/^00(?=[1-9])/, "+");

  const parsed = parsePhoneNumberFromString(typed, DEFAULT_PHONE_COUNTRY);
  if (!parsed || !parsed.isValid()) return { ok: false, message: PHONE_INVALID_MESSAGE };

  const type = parsed.getType();
  if (type && NON_MOBILE_TYPES.has(type)) return { ok: false, message: PHONE_NOT_MOBILE_MESSAGE };

  return { ok: true, e164: parsed.number };
}

/** "+447400123456" -> "+44 7400 123456", for the admin attendee list and CSV.
 *  Falls back to the stored value if it somehow doesn't parse. */
export function formatPhoneForDisplay(e164: string): string {
  const parsed = parsePhoneNumberFromString(e164);
  return parsed ? parsed.formatInternational() : e164;
}
