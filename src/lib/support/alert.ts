import "server-only";
import type { Company, SupportUrgency } from "@/types/database";
import { renderBrandedEmail } from "@/lib/email/layout";
import { sendBrandedEmail } from "@/lib/email/brevo";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The one flow in the platform the brief calls a failure condition if it's
 * slow: "if someone reaches out and nobody responds for hours, the system
 * has failed." This is why it's wired directly to Twilio + Brevo (fetch,
 * no SDK, no Zapier) rather than through the no-code glue used elsewhere --
 * see docs/ARCHITECTURE.md "Ask for Support reliability design".
 *
 * Both channels are always attempted, independently, and a failure in one
 * never blocks the other -- that's the escalation model: SMS failing
 * silently is exactly the scenario this exists to prevent, so a failure
 * here is recorded, not swallowed.
 *
 * Phase 5 hardening (see docs/ARCHITECTURE.md "Ask for Support hardening"):
 * if EVERY attempted channel fails, or a later Twilio delivery-status
 * callback confirms the SMS failed and email didn't succeed either, this
 * escalates to a global NTITT fallback contact (not the company's own
 * contact, which is the one that just failed) -- see escalateSupportRequest.
 */

export interface SupportAlertInput {
  requestId: string;
  company: Pick<
    Company,
    "support_contact_name" | "support_contact_phone" | "support_contact_email" | "name"
  >;
  contactDisplayName: string | null;
  urgency: SupportUrgency;
  contactMethod: string | null;
}

export interface ChannelResult {
  attempted: boolean;
  ok: boolean;
  providerId?: string; // Twilio MessageSid / Brevo messageId -- used to match async status callbacks
  error?: string;
  at: string;
}

export interface EscalationResult {
  reason: "dispatch_failed" | "delivery_failed" | "no_response_timeout";
  escalatedAt: string;
  sms: ChannelResult;
  email: ChannelResult;
}

/** Who an alert was sent to (finding M4). `company` is the company's own
 *  support contact; `fallback` is the NTITT fallback contact, used when the
 *  company's contact has already had COMPANY_ALERTS_PER_HOUR alerts this hour. */
export type AlertRoute = "company" | "fallback";

/** Why an alert went out: a new request, or a repeat within the attach window
 *  that RAISED the urgency of the still-open request. */
export type AlertKind = "initial" | "urgency_raised";

export interface DeliveryStatus {
  sms: ChannelResult;
  email: ChannelResult;
  route?: AlertRoute;
  kind?: AlertKind;
  escalation?: EscalationResult;
  /** Earlier dispatches for the same request (an urgency-raised re-alert
   *  replaces sms/email above so the Twilio status callback tracks the latest
   *  message; the superseded ones are kept here for the record). */
  previous?: Array<Pick<DeliveryStatus, "sms" | "email" | "route" | "kind">>;
}

export interface DispatchOptions {
  route?: AlertRoute;
  kind?: AlertKind;
}

const URGENCY_LABEL: Record<SupportUrgency, string> = {
  check_in: "wants a check-in (not urgent)",
  talk_today: "would like to talk today",
  urgent: "URGENT — needs contact now",
};

// Cap the outbound Twilio call so a hung socket can't wedge the "Ask for
// Support" submit, which awaits dispatchSupportAlert inline (finding E4). On
// timeout `fetch` throws; the catch in sendSms records it as a failed
// ChannelResult, which flows into the same both-channels-failed escalation as
// any other send failure. And the request row stays status='new', so
// monitor-support-response-time remains the final backstop.
const TWILIO_SEND_TIMEOUT_MS = 8000;

export async function dispatchSupportAlert(
  input: SupportAlertInput,
  opts: DispatchOptions = {}
): Promise<DeliveryStatus> {
  const kind: AlertKind = opts.kind ?? "initial";
  const fallback = fallbackContact();
  // Route to the NTITT fallback only when it is actually configured -- an alert
  // is never dropped because a rate cap pointed it at an empty address.
  const route: AlertRoute = opts.route === "fallback" && fallback.configured ? "fallback" : "company";

  const ackUrl = await buildAckUrl(input.requestId);
  const prefix = alertPrefix(input, route, kind);
  const target = route === "fallback" ? withFallbackContact(input) : input;
  const text = prefix ? `${prefix} ${buildMessageBody(input, ackUrl)}` : undefined;

  const [sms, email] = await Promise.all([
    sendSms(target, ackUrl, text),
    sendEmail(target, ackUrl, {
      bodyOverride: text,
      ...(route === "fallback" ? { escalationLabel: ROUTED_TO_FALLBACK_LABEL } : {}),
      ...(kind === "urgency_raised" ? { update: true } : {}),
    }),
  ]);

  const status: DeliveryStatus = { sms, email, route, kind };

  // Both channels attempted-and-failed (or neither configured) at dispatch
  // time -- don't wait for the async Twilio callback, escalate now. For a
  // company-routed alert that means the NTITT fallback; for a fallback-routed
  // one it means the company's own contact after all (never nobody).
  if (!sms.ok && !email.ok) {
    status.escalation =
      route === "fallback"
        ? await escalateToCompanyContact(input, ackUrl)
        : await escalateSupportRequest(input, "dispatch_failed");
  }

  return status;
}

const ROUTED_TO_FALLBACK_LABEL =
  "this company's support contact has already had several Ask for Support alerts in the last hour, so this one has come to NTITT";

function alertPrefix(input: SupportAlertInput, route: AlertRoute, kind: AlertKind): string | null {
  const parts: string[] = [];
  if (route === "fallback") parts.push(`ROUTED TO NTITT -- ${input.company.name}: ${ROUTED_TO_FALLBACK_LABEL}.`);
  if (kind === "urgency_raised") {
    parts.push(`UPDATE -- the person who asked for support a few minutes ago has raised it to: ${URGENCY_LABEL[input.urgency]}.`);
  }
  return parts.length ? parts.join(" ") : null;
}

function fallbackContact(): { phone: string | null; email: string | null; configured: boolean } {
  const phone = process.env.NTITT_FALLBACK_CONTACT_PHONE?.trim() || null;
  const email = process.env.NTITT_FALLBACK_CONTACT_EMAIL?.trim() || null;
  return { phone, email, configured: Boolean(phone || email) };
}

function withFallbackContact(input: SupportAlertInput): SupportAlertInput {
  const { phone, email } = fallbackContact();
  return {
    ...input,
    company: {
      ...input.company,
      support_contact_phone: phone,
      support_contact_email: email,
      support_contact_name: "NTITT (escalation)",
    },
  };
}

/** Last resort for a fallback-routed alert whose NTITT delivery failed on every
 *  channel: page the company's own contact after all, above the hourly cap. */
async function escalateToCompanyContact(input: SupportAlertInput, ackUrl: string): Promise<EscalationResult> {
  const label = "the NTITT fallback contact could not be reached";
  const body = `ESCALATION -- ${input.company.name}: ${label}. ${buildMessageBody(input, ackUrl)}`;
  const [sms, email] = await Promise.all([
    sendSms(input, ackUrl, body),
    sendEmail(input, ackUrl, { bodyOverride: body, escalationLabel: label }),
  ]);
  return { reason: "dispatch_failed", escalatedAt: new Date().toISOString(), sms, email };
}

/**
 * Called from the Twilio status webhook when an async delivery status
 * confirms failure. Only escalates if email didn't already succeed at
 * dispatch time -- if email is confirmed sent, the contact has a real shot
 * at seeing the request even though SMS specifically failed, so this
 * doesn't need to page the fallback contact on every partial SMS failure.
 */
export async function escalateOnDeliveryFailureIfNeeded(
  input: SupportAlertInput,
  emailWasOk: boolean,
  route: AlertRoute = "company"
): Promise<EscalationResult | null> {
  if (emailWasOk) return null;
  // A fallback-routed alert that failed to deliver goes to the company's own
  // contact -- re-sending to the NTITT number that just failed helps nobody.
  if (route === "fallback") {
    const result = await escalateToCompanyContact(input, await buildAckUrl(input.requestId));
    return { ...result, reason: "delivery_failed" };
  }
  return escalateSupportRequest(input, "delivery_failed");
}

export async function escalateOnResponseTimeout(
  input: SupportAlertInput
): Promise<EscalationResult> {
  return escalateSupportRequest(input, "no_response_timeout");
}

async function escalateSupportRequest(
  input: SupportAlertInput,
  reason: EscalationResult["reason"]
): Promise<EscalationResult> {
  const escalationInput = withFallbackContact(input);

  const reasonLabel: Record<EscalationResult["reason"], string> = {
    dispatch_failed: "the company's contact could not be reached (send failed)",
    delivery_failed: "the company's contact could not be reached (delivery failed)",
    no_response_timeout: "no one has acknowledged this request in time",
  };

  const ackUrl = await buildAckUrl(input.requestId);
  const escalationBody = `ESCALATION -- ${input.company.name}: ${reasonLabel[reason]}. ${buildMessageBody(input, ackUrl)}`;

  const [sms, email] = await Promise.all([
    sendSms(escalationInput, ackUrl, escalationBody),
    sendEmail(escalationInput, ackUrl, { bodyOverride: escalationBody, escalationLabel: reasonLabel[reason] }),
  ]);

  return { reason, escalatedAt: new Date().toISOString(), sms, email };
}

async function sendSms(
  input: SupportAlertInput,
  ackUrl: string,
  bodyOverride?: string
): Promise<ChannelResult> {
  const now = new Date().toISOString();
  const { support_contact_phone } = input.company;
  const accountSid = process.env.TWILIO_ACCOUNT_SID;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  const fromNumber = process.env.TWILIO_FROM_NUMBER;

  if (!support_contact_phone || !accountSid || !authToken || !fromNumber) {
    return { attempted: false, ok: false, error: "not configured", at: now };
  }

  const body = new URLSearchParams({
    To: support_contact_phone,
    From: fromNumber,
    Body: bodyOverride ?? buildMessageBody(input, ackUrl),
    ...(process.env.TWILIO_STATUS_CALLBACK_URL
      ? { StatusCallback: process.env.TWILIO_STATUS_CALLBACK_URL }
      : {}),
  });

  try {
    const res = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`,
      {
        method: "POST",
        headers: {
          Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body,
        signal: AbortSignal.timeout(TWILIO_SEND_TIMEOUT_MS),
      }
    );

    const data = await res.json();

    if (!res.ok) {
      return { attempted: true, ok: false, error: data?.message ?? `HTTP ${res.status}`, at: now };
    }

    // `queued` here is not delivery confirmation -- that arrives later via
    // the Twilio status callback (see app/api/webhooks/twilio-status). This
    // only confirms Twilio accepted the send request.
    return { attempted: true, ok: true, providerId: data.sid, at: now };
  } catch (err) {
    return { attempted: true, ok: false, error: String(err), at: now };
  }
}

async function sendEmail(
  input: SupportAlertInput,
  ackUrl: string,
  opts?: { bodyOverride?: string; escalationLabel?: string; update?: boolean }
): Promise<ChannelResult> {
  const now = new Date().toISOString();
  const { support_contact_email, support_contact_name } = input.company;

  if (!support_contact_email || !process.env.BREVO_API_KEY || !process.env.BREVO_SENDER_EMAIL) {
    return { attempted: false, ok: false, error: "not configured", at: now };
  }

  // Plaintext stays identical to the SMS body (parity + reliable fallback); the
  // HTML is the branded version built from the same structured fields.
  const text = opts?.bodyOverride ?? buildMessageBody(input, ackUrl);
  const { html } = buildSupportAlertEmail(input, ackUrl, opts?.escalationLabel, opts?.update);

  const res = await sendBrandedEmail({
    to: [{ email: support_contact_email, name: support_contact_name ?? undefined }],
    subject: `${opts?.escalationLabel ? "ESCALATION — " : ""}${opts?.update ? "UPDATE — " : ""}Ask for Support: ${input.company.name} — ${URGENCY_LABEL[input.urgency]}`,
    html,
    text,
  });

  if (!res.ok) {
    return { attempted: res.error !== "not configured", ok: false, error: res.error, at: now };
  }
  return { attempted: true, ok: true, providerId: res.messageId, at: now };
}

/** The branded HTML for a support alert — an urgent, scannable card: who, how
 *  urgent, best way to reach them, and a one-tap "mark handled" action. */
function buildSupportAlertEmail(
  input: SupportAlertInput,
  ackUrl: string,
  escalationLabel?: string,
  update?: boolean
): { html: string } {
  const who = input.contactDisplayName?.trim() || "Someone (chose to stay anonymous)";
  const details: { label: string; value: string }[] = [
    { label: "Who", value: who },
    { label: "Urgency", value: URGENCY_LABEL[input.urgency] },
    { label: "Company", value: input.company.name },
  ];
  if (input.contactMethod?.trim()) details.push({ label: "Reach them", value: input.contactMethod.trim() });

  const { html } = renderBrandedEmail({
    preheader: `${input.company.name} — ${URGENCY_LABEL[input.urgency]}`,
    heading: escalationLabel ? "Escalation — someone needs support" : "Someone’s asked for support",
    paragraphs: [
      ...(escalationLabel
        ? [`${escalationLabel}. Please reach out now.`]
        : ["Someone has asked for support. Please reach out as soon as you can."]),
      ...(update
        ? ["Update: they asked again a few minutes later and raised the urgency. This is the same request, not a new person."]
        : []),
    ],
    details,
    ...(ackUrl ? { button: { label: "I’ve got this — mark handled", url: ackUrl } } : {}),
    signoff: null,
  });
  return { html };
}

function buildMessageBody(input: SupportAlertInput, ackUrl: string): string {
  const name = input.contactDisplayName?.trim() || "Someone (chose to stay anonymous)";
  const contact = input.contactMethod ? ` Best way to reach them: ${input.contactMethod}.` : "";
  const ack = ackUrl ? ` Once you've reached out, mark it done: ${ackUrl}` : "";
  return `NTITT Ask for Support: ${name} ${URGENCY_LABEL[input.urgency]}.${contact} Respond as soon as you can.${ack}`;
}

/**
 * Verifies an inbound Twilio status-callback request actually came from
 * Twilio, per Twilio's request-validation algorithm: HMAC-SHA1 of the full
 * URL + sorted POST params, keyed by the auth token, base64-encoded,
 * compared to the X-Twilio-Signature header. Without this, the status
 * webhook would be an unauthenticated endpoint that can flip any support
 * request's delivery_status.
 */
export async function verifyTwilioSignature(
  url: string,
  params: Record<string, string>,
  signatureHeader: string | null
): Promise<boolean> {
  if (!signatureHeader) return false;
  const authToken = process.env.TWILIO_AUTH_TOKEN;
  if (!authToken) return false;

  const { createHmac, timingSafeEqual } = await import("node:crypto");
  const sortedKeys = Object.keys(params).sort();
  const data = sortedKeys.reduce((acc, key) => acc + key + params[key], url);
  const expected = createHmac("sha1", authToken).update(data, "utf8").digest("base64");

  return constantTimeStringsEqual(expected, signatureHeader, timingSafeEqual);
}

/**
 * timingSafeEqual throws on mismatched buffer lengths rather than just
 * returning false, and a length check ahead of it isn't itself a
 * meaningful timing leak here -- both compared values are fixed-length
 * HMAC digests (hex or base64) whose length is public knowledge, not a
 * secret being guessed byte by byte.
 */
function constantTimeStringsEqual(
  a: string,
  b: string,
  timingSafeEqual: (a: Buffer, b: Buffer) => boolean
): boolean {
  const bufferA = Buffer.from(a);
  const bufferB = Buffer.from(b);
  if (bufferA.length !== bufferB.length) return false;
  return timingSafeEqual(bufferA, bufferB);
}

/**
 * Single-use-in-spirit acknowledgment link included in every alert -- the
 * "mark as contacted" action a support contact can tap without needing a
 * platform login (there's no auth flow for company support contacts /
 * Anthony / first-aiders at all). Signed the same way as the Twilio
 * signature check: an HMAC the contact can't forge, not a full auth system,
 * matching the low-stakes nature of the action (marking a request contacted
 * a little early isn't a security incident). This is what the response-time
 * monitor (see src/app/api/jobs/monitor-support-response-time) reads to
 * know a request no longer needs escalating.
 *
 * EXPIRES after ACK_TOKEN_TTL_DAYS (security remediation). The link sits in SMS
 * and email inboxes indefinitely; without an expiry, anyone who ever sees an old
 * alert could still flip that request to "contacted" months later. The token is
 * `<expiresAtUnixSeconds>.<hmacHex>`, the HMAC covering the request id AND the
 * expiry, so the expiry can't be edited without breaking the signature.
 */
export const ACK_TOKEN_TTL_DAYS = 30;
const ACK_TOKEN_TTL_SECONDS = ACK_TOKEN_TTL_DAYS * 86_400;
const ACK_TOKEN_RE = /^(\d{1,12})\.([0-9a-f]{64})$/;
// LEGACY (pre-expiry) tokens: a bare HMAC of the request id. Accepted only for a
// request created inside the same TTL window, so links already in inboxes at
// deploy keep working for at most 30 days and then die like new ones. Once every
// legacy link is past that window (30 days after this ships) this branch is dead
// code and can be deleted with legacyAckTokenStillValid.
const LEGACY_ACK_TOKEN_RE = /^[0-9a-f]{64}$/;

export type AckTokenCheck = "valid" | "expired" | "invalid";

async function signAck(secret: string, requestId: string, expiresAt: number): Promise<string> {
  const { createHmac } = await import("node:crypto");
  return createHmac("sha256", secret).update(`ack.v2|${requestId}|${expiresAt}`).digest("hex");
}

export async function generateAckToken(requestId: string, nowMs: number = Date.now()): Promise<string | null> {
  const secret = process.env.SUPPORT_ACK_TOKEN_SECRET;
  if (!secret) return null;
  const expiresAt = Math.floor(nowMs / 1000) + ACK_TOKEN_TTL_SECONDS;
  return `${expiresAt}.${await signAck(secret, requestId, expiresAt)}`;
}

/** Full check, telling an expired link apart from a bad one so the landing page
 *  can say which. Signature first: "expired" is only ever reported for a token
 *  we really issued. */
export async function checkAckToken(
  requestId: string,
  token: string,
  nowMs: number = Date.now()
): Promise<AckTokenCheck> {
  const secret = process.env.SUPPORT_ACK_TOKEN_SECRET;
  if (!secret || !requestId || !token) return "invalid";
  const { createHmac, timingSafeEqual } = await import("node:crypto");

  const m = ACK_TOKEN_RE.exec(token);
  if (m) {
    const expiresAt = Number(m[1]);
    const expected = await signAck(secret, requestId, expiresAt);
    if (!constantTimeStringsEqual(expected, m[2], timingSafeEqual)) return "invalid";
    return Math.floor(nowMs / 1000) < expiresAt ? "valid" : "expired";
  }

  if (LEGACY_ACK_TOKEN_RE.test(token)) {
    const expected = createHmac("sha256", secret).update(requestId).digest("hex");
    if (!constantTimeStringsEqual(expected, token, timingSafeEqual)) return "invalid";
    return (await legacyAckTokenStillValid(requestId, nowMs)) ? "valid" : "expired";
  }

  return "invalid";
}

export async function verifyAckToken(requestId: string, token: string, nowMs: number = Date.now()): Promise<boolean> {
  return (await checkAckToken(requestId, token, nowMs)) === "valid";
}

/** A legacy token carries no expiry, so its age is the request's own age. Fails
 *  closed: an unknown request or a failed lookup is treated as expired. */
async function legacyAckTokenStillValid(requestId: string, nowMs: number): Promise<boolean> {
  try {
    const { data, error } = await createAdminClient("private")
      .from("support_requests")
      .select("created_at")
      .eq("id", requestId)
      .maybeSingle();
    if (error || !data?.created_at) return false;
    const created = Date.parse(String(data.created_at));
    return Number.isFinite(created) && nowMs - created < ACK_TOKEN_TTL_SECONDS * 1000;
  } catch {
    return false;
  }
}

async function buildAckUrl(requestId: string): Promise<string> {
  const token = await generateAckToken(requestId);
  const siteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  if (!token || !siteUrl) return "";
  // Points at the /support/ack landing PAGE, not the old /api ack route: the
  // GET there is side-effect-free, and the request is only marked contacted
  // when the first-aider taps the button (a POST). This is what stops an
  // email/SMS link-scanner from auto-acknowledging and silencing the
  // escalation (finding E5). The old /api route still redirects here, so
  // already-sent alerts keep working.
  const url = new URL("/support/ack", siteUrl);
  url.searchParams.set("request", requestId);
  url.searchParams.set("token", token);
  return url.toString();
}
