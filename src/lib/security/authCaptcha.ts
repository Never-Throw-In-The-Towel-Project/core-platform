/**
 * The bot check on the auth forms. Shared by the client widget and the server
 * actions, so no "server-only" here.
 *
 * Supabase Auth verifies this token itself, once CAPTCHA protection is switched
 * on in its dashboard. We only pass it along: a Turnstile token is single-use,
 * so checking it here first would make Supabase's check fail. Until the setting
 * is on, Supabase ignores the token.
 */
export const AUTH_CAPTCHA_FIELD = "captchaToken";

/** Cloudflare's documented maximum token length. */
const MAX_TOKEN_LENGTH = 2048;

export const CAPTCHA_FAILED_MESSAGE =
  "We couldn’t confirm you’re not a robot. Wait for the quick check above the button to finish, then try again.";

export function captchaTokenFrom(formData: FormData): string | undefined {
  const token = formData.get(AUTH_CAPTCHA_FIELD);
  return typeof token === "string" && token.length > 0 && token.length <= MAX_TOKEN_LENGTH ? token : undefined;
}

/** True for Supabase Auth's "CAPTCHA missing or rejected" error. It is raised
 *  before any account lookup, so showing it reveals nothing about the email. */
export function isCaptchaError(error: { code?: string } | null | undefined): boolean {
  return error?.code === "captcha_failed";
}
