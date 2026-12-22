import "server-only";

/**
 * Post an operator alert into the team's Google Chat room (the "Dev Reports" space)
 * through a Chat incoming webhook. Vercel's alerts can't fire on a log keyword,
 * so this is how billing problems reach a human.
 *
 * GOOGLE_CHAT_ALERT_WEBHOOK_URL is the webhook URL Google Chat gives you
 * (Space -> Apps & integrations -> Webhooks). It embeds a key and token, so it
 * is a SECRET: anyone holding it can post into the room. Unset = no post (the
 * structured log lines still record everything).
 *
 * Never throws and never waits long: an alert must not change the outcome or
 * the latency of the request that raised it. Messages carry ids and counts only,
 * never member PII.
 */
const CHAT_HOST = "chat.googleapis.com";
const TIMEOUT_MS = 4000;
const MAX_TEXT = 4000;

export type ChatAlertResult = "sent" | "no_webhook" | "throttled" | "failed";

function webhookUrl(): URL | null {
  const raw = process.env.GOOGLE_CHAT_ALERT_WEBHOOK_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    // Only ever post to Google Chat: a mistyped or tampered value must not turn
    // this into a request to an arbitrary host.
    return url.protocol === "https:" && url.hostname === CHAT_HOST ? url : null;
  } catch {
    return null;
  }
}

export async function postChatAlert(text: string): Promise<ChatAlertResult> {
  const url = webhookUrl();
  if (!url) return "no_webhook";
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: JSON.stringify({ text: text.slice(0, MAX_TEXT) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(JSON.stringify({ event: "ops_chat_alert_failed", status: res.status }));
      return "failed";
    }
    return "sent";
  } catch (err) {
    console.error(JSON.stringify({ event: "ops_chat_alert_failed", cause: String(err).slice(0, 200) }));
    return "failed";
  }
}

// Per-instance throttle for alerts that can fire in bursts (a webhook outage
// fails every event, and Stripe retries each one). Serverless instances don't
// share memory, so this caps the noise rather than guaranteeing one post.
const lastSent = new Map<string, number>();

export async function postThrottledChatAlert(
  key: string,
  text: string,
  windowMs: number,
  nowMs: number = Date.now()
): Promise<ChatAlertResult> {
  const prev = lastSent.get(key);
  if (prev !== undefined && nowMs - prev < windowMs) return "throttled";
  lastSent.set(key, nowMs);
  return postChatAlert(text);
}

/** Test hook: forget throttle state. */
export function resetChatAlertThrottle(): void {
  lastSent.clear();
}
