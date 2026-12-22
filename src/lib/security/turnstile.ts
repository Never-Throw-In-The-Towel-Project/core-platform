import "server-only";

/**
 * Cloudflare Turnstile server-side verification (finding M5).
 *
 * The guest booking form is public and unauthenticated, and each submit makes
 * this app send an email (from our authenticated Brevo domain) to whatever
 * address was typed in. Without a bot check, a script can drive that form to
 * send our mail to arbitrary inboxes. The widget on the form (GuestBookingForm
 * -> TurnstileWidget) produces a single-use token; it is worthless until it is
 * verified HERE, server-side, against the secret key -- a token's presence
 * alone proves nothing.
 *
 * Fails CLOSED: no secret configured, no/oversized token, a network error or
 * timeout, or any non-success response all return ok:false and the caller
 * refuses the booking (guests are pointed at signing in instead, so there is
 * always a way to book). When the response carries an `action` (the widget sets
 * one), it must match, so a token minted for a different widget on the same
 * sitekey can't be replayed here.
 *
 * Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
 * Tokens are single-use and expire after 5 minutes; the client resets the widget
 * after every submit.
 */

export const TURNSTILE_SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Cloudflare's documented maximum token length. */
export const TURNSTILE_MAX_TOKEN_LENGTH = 2048;

const VERIFY_TIMEOUT_MS = 5000;

export type TurnstileResult =
  | { ok: true }
  | { ok: false; reason: "not_configured" | "missing_token" | "rejected" | "action_mismatch" | "unavailable" };

export function isTurnstileConfigured(): boolean {
  return Boolean(process.env.TURNSTILE_SECRET_KEY?.trim());
}

export async function verifyTurnstileToken(
  token: unknown,
  opts: { expectedAction: string; remoteIp?: string | null }
): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET_KEY?.trim();
  if (!secret) return { ok: false, reason: "not_configured" };

  if (typeof token !== "string" || token.length === 0 || token.length > TURNSTILE_MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "missing_token" };
  }

  const body = new URLSearchParams({ secret, response: token });
  if (opts.remoteIp) body.set("remoteip", opts.remoteIp);

  let data: { success?: unknown; action?: unknown; "error-codes"?: unknown };
  try {
    const res = await fetch(TURNSTILE_SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
      cache: "no-store",
    });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    data = await res.json();
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  if (data?.success !== true) return { ok: false, reason: "rejected" };
  // An empty/absent action (e.g. Cloudflare's dummy test keys) is not a mismatch.
  if (typeof data.action === "string" && data.action !== "" && data.action !== opts.expectedAction) {
    return { ok: false, reason: "action_mismatch" };
  }
  return { ok: true };
}

/** Best-effort client IP for `remoteip` (optional to Cloudflare). Vercel sets
 *  x-forwarded-for with the client first; x-real-ip as a fallback. */
export function clientIpFrom(headers: Headers): string | null {
  const xff = headers.get("x-forwarded-for");
  const first = xff?.split(",")[0]?.trim();
  if (first) return first;
  return headers.get("x-real-ip")?.trim() || null;
}
