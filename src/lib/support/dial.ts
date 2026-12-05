/**
 * Turn a helpline DISPLAY label into a dialable `tel:` target, client-side.
 *
 * The server derives the canonical target with resolveHelplineTel() (from the
 * raw env number), but that module is server-only, and the Ask-for-Support
 * dialog -- a client component reached from ~6 call sites -- only receives the
 * display label (e.g. "116 123 (Samaritans, free, 24/7)"). So the dialog can
 * still offer a one-tap call on a phone, this mirrors resolveHelplineTel()'s
 * normalisation on the label: parenthetical notes are dropped FIRST (so "24/7"
 * never leaks digits into the number), then everything but digits and a
 * leading `+` is stripped.
 *
 * Returns null when nothing plausibly dialable is left (fewer than 3 digits),
 * so the caller renders plain text rather than a broken link.
 */
export function dialableFromLabel(label: string | null | undefined): string | null {
  if (!label) return null;
  const withoutNotes = label.replace(/\([^)]*\)/g, " ");
  const normalized = withoutNotes.trim().replace(/(?!^)\+/g, "").replace(/[^0-9+]/g, "");
  const digits = normalized.replace(/\+/g, "");
  return digits.length >= 3 ? normalized : null;
}
