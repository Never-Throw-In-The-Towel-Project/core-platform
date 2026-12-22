/**
 * `next` (where to send someone after login) is carried through a query
 * param and a hidden form field, both outside this app's control once
 * they're on the wire -- only a same-origin relative path is ever honoured.
 * Shared by the login/signup actions, /auth/callback, /auth/confirm and the
 * auth email hook so every side of the post-login redirect agrees on what's
 * safe.
 *
 * Finding M3: the previous version was a list of string checks (`/` prefix, no
 * `//`, no `\`, no `://`). That is the wrong shape -- it guesses at how the
 * browser will parse the value instead of asking the parser. The WHATWG URL
 * parser (which browsers apply to a `Location` header) silently STRIPS ASCII
 * tab / LF / CR from anywhere in the input and trims leading/trailing C0
 * control-or-space, so `/\t/evil.com` passes every string check yet resolves to
 * `//evil.com` -> `https://evil.com`. A victim signs in on the genuine site with
 * their real password and is then bounced to an attacker host.
 *
 * Now:
 *   1. Reject any character <= 0x20 (C0 controls and space) or 0x7F (DEL)
 *      outright -- these are exactly what the parser strips or trims, and none
 *      belongs in a path this app generates (a real space is sent as `%20`).
 *   2. Keep the structural rules: must start with a single `/`, no backslash
 *      (browsers fold `\` -> `/` in http(s) URLs, so `/\evil.com` is `//evil.com`).
 *   3. Resolve with the real parser against a fixed origin and require the
 *      result to stay on that origin. A fixed sentinel origin is used rather
 *      than NEXT_PUBLIC_SITE_URL so the check is identical in every environment
 *      and can never be weakened by a missing/misconfigured env var: if a value
 *      resolved against ANY base keeps that base's origin, it is a same-origin
 *      relative reference.
 *
 * Callers still redirect to the ORIGINAL string (not the parsed one); that is
 * safe because steps 1-2 remove every character the browser would rewrite, so
 * what we validated is what the browser will follow.
 */
const CHECK_ORIGIN = "https://redirect-check.invalid";

// Generous but bounded: a login `next` is a path + short query, never a novel.
const MAX_REDIRECT_PATH_LENGTH = 2048;

export function isSafeRedirectPath(path: string): boolean {
  if (typeof path !== "string" || path.length === 0 || path.length > MAX_REDIRECT_PATH_LENGTH) {
    return false;
  }

  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f) return false;
  }

  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    return false;
  }

  let resolved: URL;
  try {
    resolved = new URL(path, CHECK_ORIGIN);
  } catch {
    return false;
  }
  return resolved.origin === CHECK_ORIGIN;
}
