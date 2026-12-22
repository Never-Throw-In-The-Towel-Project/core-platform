import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { headers } from "next/headers";
import { clientIpFrom } from "@/lib/security/turnstile";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Rate limits for the public auth forms, counted in Postgres (see
 * 20261222200000_auth_rate_limits.sql for why Supabase Auth's own per-IP limits
 * don't single out a visitor when our server makes the call).
 *
 * This only guards OUR forms. Supabase Auth is also reachable directly with the
 * public anon key, which is what its CAPTCHA setting is for
 * (docs/AUTH_ABUSE_PROTECTION.md). Neither layer replaces the other.
 *
 * FAILS OPEN: if the counter can't be reached, the attempt goes ahead and an
 * `auth_rate_limit_unavailable` line is logged. A database hiccup must not stop
 * members signing in.
 *
 * How the numbers were chosen:
 *  - ip: generous, because a whole workplace can share one address.
 *  - emailAndIp: the tight password-guessing limit. It is per address so that
 *    someone guessing at a member's account can't lock the member out.
 *  - email: catches guessing spread over many addresses, and caps how much mail
 *    one inbox can be sent. A member who hits it on one form still has the other
 *    way of signing in.
 */
type Limit = { max: number; windowSeconds: number };
type ActionLimits = { ip: Limit; emailAndIp?: Limit; email: Limit };

const MINUTE = 60;
const HOUR = 60 * MINUTE;

export const AUTH_RATE_LIMITS = {
  password_login: {
    ip: { max: 100, windowSeconds: 15 * MINUTE },
    emailAndIp: { max: 10, windowSeconds: 15 * MINUTE },
    email: { max: 50, windowSeconds: HOUR },
  },
  magic_link: {
    ip: { max: 100, windowSeconds: HOUR },
    email: { max: 5, windowSeconds: HOUR },
  },
  password_reset: {
    ip: { max: 50, windowSeconds: HOUR },
    email: { max: 5, windowSeconds: HOUR },
  },
  signup: {
    ip: { max: 100, windowSeconds: HOUR },
    email: { max: 5, windowSeconds: HOUR },
  },
} as const satisfies Record<string, ActionLimits>;

export type AuthRateLimitAction = keyof typeof AUTH_RATE_LIMITS;

const CHECK_TIMEOUT_MS = 2000;

/**
 * The part of an address that identifies one connection: IPv4 as is, IPv6 cut to
 * its /64, since a single home line is handed a whole /64 to pick from. Returns
 * null for anything that isn't an IP address.
 */
export function rateLimitIpKey(ip: string | null): string | null {
  if (!ip) return null;
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return null;

  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];

  // Only the first four groups matter; "::" stands for a run of zero groups.
  const [head, tail] = ip.split("%")[0].toLowerCase().split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail ? tail.split(":") : [];
  // A dotted IPv4 tail takes the room of two groups.
  const tailLength = tailGroups.length + (tail?.includes(".") ? 1 : 0);
  const groups =
    tail === undefined
      ? headGroups
      : [...headGroups, ...Array(Math.max(0, 8 - headGroups.length - tailLength)).fill("0"), ...tailGroups];
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** Keyed hash, so the table never holds an email or IP address. Rotating the
 *  service-role key just starts the counters again. */
function hashKey(action: string, kind: string, value: string): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("SUPABASE_SERVICE_ROLE_KEY is not set");
  const digest = createHmac("sha256", secret).update(`auth-rate-limit\n${action}\n${kind}\n${value}`).digest("hex");
  return `${action}:${kind}:${digest}`;
}

/** Counts this attempt. False means it is over a limit and must not proceed. */
export async function allowAuthAttempt(action: AuthRateLimitAction, email: string): Promise<boolean> {
  try {
    const limits: ActionLimits = AUTH_RATE_LIMITS[action];
    const ip = rateLimitIpKey(clientIpFrom(await headers()));
    const who = email.trim().toLowerCase();

    // Order matters: the function stops at the first limit exceeded.
    const checks: { key: string; limit: Limit }[] = [];
    if (ip) checks.push({ key: hashKey(action, "ip", ip), limit: limits.ip });
    if (ip && limits.emailAndIp) {
      checks.push({ key: hashKey(action, "email_ip", `${who}\n${ip}`), limit: limits.emailAndIp });
    }
    checks.push({ key: hashKey(action, "email", who), limit: limits.email });

    const { data, error } = await createAdminClient()
      .rpc("hit_auth_rate_limits", {
        p_keys: checks.map((c) => c.key),
        p_limits: checks.map((c) => c.limit.max),
        p_window_seconds: checks.map((c) => c.limit.windowSeconds),
      })
      .abortSignal(AbortSignal.timeout(CHECK_TIMEOUT_MS));
    if (error) {
      logUnavailable(action, error.message);
      return true;
    }
    if (data === false) {
      // No email or address in the log line, only which form was limited.
      console.warn(JSON.stringify({ event: "auth_rate_limited", action }));
      return false;
    }
    return true;
  } catch (err) {
    logUnavailable(action, err);
    return true;
  }
}

function logUnavailable(action: string, cause: unknown) {
  console.error(
    JSON.stringify({ event: "auth_rate_limit_unavailable", action, cause: String(cause).slice(0, 300) })
  );
}
