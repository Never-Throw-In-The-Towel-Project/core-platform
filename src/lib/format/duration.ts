// The member-facing length of a video ("22 sec", "3 min"), shared by every card,
// carousel and watch page so they all agree. PURE, unit-tested.
//
// Under a minute shows seconds: most of the Physical Fitness library is 15–45s
// exercise demos, which used to round to a misleading "0 min". A minute and over
// rounds to whole minutes, as before ("2 min 36 sec" is noise on a poster).

/** A video's length for display, or null when it's unknown / not positive. */
export function formatDuration(seconds: number | null | undefined): string | null {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) return null;
  const whole = Math.round(seconds);
  if (whole < 60) return `${Math.max(1, whole)} sec`;
  return `${Math.round(whole / 60)} min`;
}
