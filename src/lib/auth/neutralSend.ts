import "server-only";
import { after } from "next/server";
import { isCaptchaError } from "@/lib/security/authCaptcha";

/**
 * Ask Supabase Auth to send an email without revealing whether the address has
 * an account. On a wellbeing platform, "is this person a member?" is private.
 *
 * Supabase answers differently for a member and a stranger in several ways:
 *  - sign-in link, no account: `otp_disabled`
 *  - an account asked again within a minute: `over_email_send_rate_limit`
 *  - an account whose email failed to send: a 5xx
 *  - time: only a real account waits for an email to go out
 *
 * So every outcome that could depend on the account comes back as "sent", and
 * always after the same time. A slower send finishes in the background. The real
 * outcome is logged, never shown.
 *
 * Two outcomes are safe to report, because they happen before any account lookup:
 *  - captcha_failed: the bot check was missing or rejected
 *  - unavailable: Supabase couldn't be reached, or its per-IP limit was hit
 */
export type NeutralSendResult = "sent" | "captcha_failed" | "unavailable";

/** Long enough for a normal send to finish, short enough not to feel stuck. */
export const NEUTRAL_RESPONSE_MS = 1500;

type AuthError = { code?: string; status?: number; message?: string } | null;

export async function sendNeutrally(
  action: string,
  send: () => Promise<{ error: AuthError }>
): Promise<NeutralSendResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), NEUTRAL_RESPONSE_MS);
  });
  const outcome = classify(action, send);

  const first = await Promise.race([outcome, deadline]);
  if (first === "deadline") {
    // Keep the function alive until the email has gone.
    after(outcome);
    return "sent";
  }
  if (first === "sent") {
    await deadline;
    return "sent";
  }
  clearTimeout(timer);
  return first;
}

/** Never rejects. */
async function classify(action: string, send: () => Promise<{ error: AuthError }>): Promise<NeutralSendResult> {
  let error: AuthError;
  try {
    ({ error } = await send());
  } catch (err) {
    log(action, { cause: String(err).slice(0, 300) });
    return "unavailable";
  }
  if (!error) return "sent";
  if (isCaptchaError(error)) return "captcha_failed";
  // No account. Expected, and not worth a log line.
  if (error.code === "otp_disabled") return "sent";

  log(action, { code: error.code, status: error.status });
  // Status 0 is auth-js's "no response at all".
  if (error.status === 0 || error.code === "over_request_rate_limit") return "unavailable";
  return "sent";
}

/** No email address in the line, only which form and what Supabase said. */
function log(action: string, detail: Record<string, unknown>) {
  console.error(JSON.stringify({ event: "auth_email_not_sent", action, ...detail }));
}
