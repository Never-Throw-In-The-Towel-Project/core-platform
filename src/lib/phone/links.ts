// Contact links for a stored E.164 number. Dependency-free so client components
// (the admin attendee roster) can use them without pulling in libphonenumber.

/** A click-to-chat WhatsApp link (wa.me wants the digits only, no "+"). */
export function whatsAppUrl(e164: string): string {
  return `https://wa.me/${e164.replace(/\D/g, "")}`;
}

/** A tap-to-call link. E.164 is already a valid tel: URI body. */
export function telUrl(e164: string): string {
  return `tel:${e164}`;
}
