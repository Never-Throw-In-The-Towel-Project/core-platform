import { NextResponse, type NextRequest } from "next/server";
import { verifyStandardWebhook } from "@/lib/auth/webhookVerify";
import { claimWebhookId, releaseWebhookId } from "@/lib/auth/webhookReplay";
import { buildAuthEmail } from "@/lib/auth/authEmailContent";
import { sendBrandedEmail } from "@/lib/email/brevo";
import { isSafeRedirectPath } from "@/lib/auth/redirect";

// node:crypto (signature verification) needs the Node.js runtime, not Edge.
export const runtime = "nodejs";

type EmailData = {
  token_hash?: string;
  email_action_type?: string;
  redirect_to?: string;
  site_url?: string;
  token?: string;
};

/**
 * Supabase Auth "Send Email" hook. When enabled on the project, GoTrue POSTs
 * every auth email here (signed, Standard Webhooks) INSTEAD of sending it
 * itself; we render it from the shared branded layout and send via Brevo, so
 * auth mail matches every other NTITT email and comes from the same sender.
 *
 * Security: the request is HMAC-verified against SUPABASE_AUTH_HOOK_SECRET
 * before we act (a forged call is rejected), and each verified `webhook-id` is
 * accepted once per 10 minutes (a replay of a captured request inside the
 * 5-minute timestamp window is ACKed without sending again; see
 * src/lib/auth/webhookReplay.ts). Deliverability: on a
 * Brevo failure we return the Standard error shape so GoTrue surfaces "couldn't
 * send" to the user rather than silently dropping a sign-in link.
 */
export async function POST(req: NextRequest) {
  const raw = await req.text();

  const webhookId = req.headers.get("webhook-id");
  const verified = verifyStandardWebhook(
    raw,
    {
      id: webhookId,
      timestamp: req.headers.get("webhook-timestamp"),
      signature: req.headers.get("webhook-signature"),
    },
    process.env.SUPABASE_AUTH_HOOK_SECRET,
    Math.floor(Date.now() / 1000)
  );
  if (!verified) {
    // A burst of these when an auth email is attempted = the hook secret doesn't
    // match between Supabase and this deployment (GoTrue then reports the email as
    // failed to send). Logged so that symptom is visible in the deployment logs.
    console.warn("[auth/send-email] rejected an unverified request — check SUPABASE_AUTH_HOOK_SECRET matches Supabase");
    return NextResponse.json({ error: { http_code: 401, message: "invalid signature" } }, { status: 401 });
  }

  // verifyStandardWebhook rejects a missing id, so it is set here.
  const id = webhookId as string;

  let payload: { user?: { email?: string }; email_data?: EmailData };
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: { http_code: 400, message: "invalid payload" } }, { status: 400 });
  }

  // Recipient is the account's own address. NOTE: the app does not currently
  // trigger an email-change flow (no updateUser({email}) anywhere). If one is
  // ever added, verify which address GoTrue expects the "confirm new email" mail
  // to reach for `email_action_type === "email_change"` -- it may be the NEW
  // address, carried separately in the payload, rather than user.email here.
  const to = payload.user?.email;
  const data = payload.email_data;
  if (!to || !data?.email_action_type) {
    return NextResponse.json({ error: { http_code: 400, message: "missing fields" } }, { status: 400 });
  }

  // Replay guard, AFTER verification (so unsigned junk never touches the DB) and
  // after the cheap shape checks. A replay gets 200 with nothing sent: if it is a
  // genuine duplicate delivery the first one already sent the email, and an error
  // here would make GoTrue tell the user it failed.
  const claim = await claimWebhookId(id);
  if (claim === "replay") {
    console.warn("[auth/send-email] ignored a replayed webhook-id (already handled in the last 10 minutes)");
    return NextResponse.json({}, { status: 200 });
  }

  let subject: string, html: string, text: string;
  try {
    // buildActionUrl does `new URL(...)`, which throws if the site-URL base is
    // empty (a misconfigured deployment) -- fail cleanly with the error shape
    // rather than an uncaught 500.
    ({ subject, html, text } = buildAuthEmail({
      actionType: String(data.email_action_type),
      actionUrl: buildActionUrl(data),
      token: data.token ? String(data.token) : undefined,
    }));
  } catch (err) {
    console.error("[auth/send-email] could not build email (check NEXT_PUBLIC_SITE_URL)", err);
    if (claim === "claimed") await releaseWebhookId(id);
    return NextResponse.json({ error: { http_code: 500, message: "could not build email" } }, { status: 500 });
  }

  const res = await sendBrandedEmail({ to, subject, html, text });
  if (!res.ok) {
    // The real Brevo cause (bad/absent BREVO_API_KEY, unauthenticated sender, a
    // Brevo API error) so a failed auth email is diagnosable here rather than
    // only as a generic GoTrue error upstream. Let GoTrue still report the
    // failure (auth needs the email to have actually been sent).
    console.error("[auth/send-email] Brevo send failed", {
      actionType: data.email_action_type,
      cause: res.error,
    });
    if (claim === "claimed") await releaseWebhookId(id);
    return NextResponse.json({ error: { http_code: 500, message: res.error ?? "send failed" } }, { status: 500 });
  }
  return NextResponse.json({}, { status: 200 });
}

/** Build the on-domain verify link the email button points at. We use the
 *  token_hash + /auth/confirm flow (not the PKCE code) so the link stays on our
 *  own domain, and preserve any safe post-verify `next` from redirect_to. */
function buildActionUrl(data: EmailData): string {
  const base = process.env.NEXT_PUBLIC_SITE_URL || data.site_url || "";
  const url = new URL("/auth/confirm", base);
  url.searchParams.set("token_hash", String(data.token_hash ?? ""));
  url.searchParams.set("type", String(data.email_action_type ?? ""));
  const next = extractNext(data.redirect_to);
  if (next) url.searchParams.set("next", next);
  return url.toString();
}

function extractNext(redirectTo: string | undefined): string | null {
  if (!redirectTo) return null;
  try {
    const n = new URL(redirectTo).searchParams.get("next");
    return n && isSafeRedirectPath(n) ? n : null;
  } catch {
    return null;
  }
}
