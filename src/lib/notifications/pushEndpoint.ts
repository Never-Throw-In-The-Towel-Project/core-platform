/**
 * Which Web Push endpoints this app will ever store or POST to (finding L4).
 *
 * A push subscription's `endpoint` is a URL the BROWSER hands us, but it reaches
 * the server as plain member input (the subscribeToPush action, or a direct
 * PostgREST insert into public.push_subscriptions). The dispatch cron then makes
 * a server-side POST to it with web-push. Unvalidated, that is a blind SSRF
 * primitive: a member could register `http://169.254.169.254/...`, an internal
 * hostname, or any third-party URL and have our infrastructure call it on a
 * schedule.
 *
 * So an endpoint must be `https:` on the default port, carry no credentials,
 * and be on a known browser push service:
 *   - fcm.googleapis.com                 Chrome, Edge-on-Android, Opera, Brave, Samsung Internet
 *   - updates.push.services.mozilla.com  Firefox
 *   - *.push.apple.com                   Safari (web.push.apple.com)
 *   - *.notify.windows.com               Edge on Windows (WNS, e.g. wns2-par02p.notify.windows.com)
 *
 * The SAME rule is enforced by the database (push_subscriptions_endpoint_allowed
 * CHECK, migration 20261222000000_security_wave4_pr6.sql) so the REST path can't
 * skip it, and the cron re-checks before sending. Keep the three in lockstep --
 * pushEndpoint.test.ts and harness assertion 41 pin the same cases.
 */

const EXACT_HOSTS = new Set(["fcm.googleapis.com", "updates.push.services.mozilla.com"]);
const SUFFIX_HOSTS = [".push.apple.com", ".notify.windows.com"];

export const MAX_PUSH_ENDPOINT_LENGTH = 1024;

export function isAllowedPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== "string" || endpoint.length === 0 || endpoint.length > MAX_PUSH_ENDPOINT_LENGTH) {
    return false;
  }
  // Printable ASCII only (0x21-0x7E): no whitespace/control chars, which the
  // URL parser would silently strip (so what we validated wouldn't be what gets
  // stored), and nothing non-ASCII. Real push endpoints are plain ASCII.
  for (let i = 0; i < endpoint.length; i++) {
    const c = endpoint.charCodeAt(i);
    if (c <= 0x20 || c >= 0x7f) return false;
  }
  // Must literally start with https:// (lower-case) so the DB regex and this
  // check agree on exactly the same strings.
  if (!endpoint.startsWith("https://")) return false;

  let u: URL;
  try {
    u = new URL(endpoint);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") return false;
  // The raw authority must be exactly the hostname -- rejects userinfo, ports,
  // upper-case or percent-encoded hosts that the parser would normalise.
  const authority = endpoint.slice("https://".length).split(/[/?#]/, 1)[0];
  if (authority !== u.hostname) return false;
  // ...and a path must follow the host (every push service issues one).
  if (endpoint.charAt("https://".length + authority.length) !== "/") return false;

  const host = u.hostname;
  if (EXACT_HOSTS.has(host)) return true;
  return SUFFIX_HOSTS.some((suffix) => host.endsWith(suffix) && /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host.slice(0, -suffix.length)));
}

// p256dh is an uncompressed P-256 point (65 bytes -> 87 base64url chars); auth
// is a 16-byte secret (22 chars). Browsers send unpadded base64url; allow
// optional `=` padding for robustness, and bound the length.
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

export function isValidPushKeys(keys: unknown): keys is { p256dh: string; auth: string } {
  if (typeof keys !== "object" || keys === null) return false;
  const { p256dh, auth } = keys as { p256dh?: unknown; auth?: unknown };
  return (
    typeof p256dh === "string" &&
    typeof auth === "string" &&
    p256dh.length >= 80 &&
    p256dh.length <= 100 &&
    auth.length >= 16 &&
    auth.length <= 32 &&
    B64URL.test(p256dh) &&
    B64URL.test(auth)
  );
}
