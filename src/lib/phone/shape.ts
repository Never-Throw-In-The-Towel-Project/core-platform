// Client-side pre-submit check for phone fields. Deliberately lax -- the
// server's normalizePhone (./normalize.ts, full libphonenumber metadata) is the
// real gate; this only catches an empty field or obvious junk before a
// round-trip, so the browser bundle doesn't carry the number-range metadata.
// Same split as the signup email field (isLikelyEmail vs z.email()).

export function phoneShapeError(value: string): string | null {
  const v = value.trim();
  if (!v) return "Enter your mobile number.";
  const digits = v.replace(/\D/g, "");
  if (!/^[+\d\s().-]+$/.test(v) || digits.length < 7 || digits.length > 15) {
    return "Enter a valid mobile number.";
  }
  return null;
}
