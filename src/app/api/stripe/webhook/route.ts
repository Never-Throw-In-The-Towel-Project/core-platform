import { NextResponse, type NextRequest } from "next/server";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe/client";
import { syncSubscriptionFromStripe } from "@/lib/billing/sync";
import { postThrottledChatAlert } from "@/lib/ops/chatAlert";
import { syncCompanySubscriptionFromStripe, isCompanyStripeCustomer } from "@/lib/billing/companyBilling";

// Stripe signature verification needs the RAW body + node:crypto, so the Node
// runtime (not Edge) and no caching. Same constraints as /api/auth/send-email.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Stripe webhook — the authoritative sync of subscription state into our DB.
 *
 * Every event is HMAC-verified against STRIPE_WEBHOOK_SECRET before we act (a
 * forged/replayed call is rejected). Entitlement is granted ONLY here, never from
 * the Checkout success redirect. Every handler syncs from the subscription as
 * Stripe holds it NOW (re-fetched), never from the event payload, so delivery
 * order and retries can't regress state; writes are idempotent upserts. Register the endpoint in the Stripe dashboard
 * (…/api/stripe/webhook) to obtain STRIPE_WEBHOOK_SECRET. See
 * docs/SUBSCRIPTIONS_PLAN.md.
 */
const HANDLED = new Set<string>([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
]);

/**
 * The ONE log line every 500 from this endpoint emits (security remediation:
 * webhook alerting). A 500 means Stripe will retry, and if it keeps failing
 * Stripe eventually disables the endpoint, at which point subscription state
 * silently stops syncing. So each 500 writes a single-line JSON record with a
 * fixed `event` key that a Vercel log alert matches on (query
 * `stripe_webhook_failed`). Ids and error text only, never payloads or PII.
 * It also posts to the team's Google Chat room (throttled per failure reason,
 * see src/lib/ops/chatAlert.ts), because Vercel can't alert on a log keyword.
 */
const FAILURE_EVENT = "stripe_webhook_failed";
/** One Chat post per failure reason per 10 minutes per instance: Stripe retries
 *  every failed event, so an outage would otherwise flood the room. */
const CHAT_ALERT_WINDOW_MS = 10 * 60_000;

type FailureReason = "not_configured" | "handler_error" | "unexpected_error";

async function failed(
  reason: FailureReason,
  ctx: { stripeEventId?: string; stripeEventType?: string; cause?: unknown } = {}
): Promise<NextResponse> {
  const cause = ctx.cause === undefined ? null : String(ctx.cause).slice(0, 500);
  console.error(
    JSON.stringify({
      event: FAILURE_EVENT,
      reason,
      stripe_event_id: ctx.stripeEventId ?? null,
      stripe_event_type: ctx.stripeEventType ?? null,
      cause,
    })
  );
  // Never throws; bounded by its own short timeout.
  await postThrottledChatAlert(
    `stripe_webhook_failed:${reason}`,
    [
      `🚨 *Stripe webhook failed* (${reason}). Stripe will retry; if this keeps happening, subscriptions stop syncing.`,
      ctx.stripeEventType ? `Event: ${ctx.stripeEventType} ${ctx.stripeEventId ?? ""}`.trim() : null,
      cause ? `Cause: ${cause.slice(0, 300)}` : null,
      "Further failures for this reason are muted for 10 minutes. Search the Vercel logs for stripe_webhook_failed.",
    ]
      .filter(Boolean)
      .join("\n"),
    CHAT_ALERT_WINDOW_MS
  );
  const message = reason === "not_configured" ? "not configured" : "handler error";
  return NextResponse.json({ error: { message } }, { status: 500 });
}

export async function POST(req: NextRequest) {
  try {
    return await processWebhook(req);
  } catch (err) {
    // Anything not already mapped to a response (e.g. reading the body failed).
    // Still a 500, so it still emits the alertable line.
    return failed("unexpected_error", { cause: err });
  }
}

async function processWebhook(req: NextRequest): Promise<NextResponse> {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  if (!secret) {
    return failed("not_configured", { cause: "STRIPE_WEBHOOK_SECRET is not set" });
  }

  const sig = req.headers.get("stripe-signature");
  if (!sig) {
    return NextResponse.json({ error: { message: "missing signature" } }, { status: 400 });
  }

  // RAW body — constructEvent verifies the signature over the exact bytes.
  const raw = await req.text();
  let event: Stripe.Event;
  try {
    event = getStripe().webhooks.constructEvent(raw, sig, secret);
  } catch {
    // Verification failed: not from Stripe, or STRIPE_WEBHOOK_SECRET doesn't match
    // the endpoint's secret in the Stripe dashboard. Logged so that's visible.
    // (A 400, not a 500: anyone can POST here, so this must not page anyone.)
    console.warn("[stripe/webhook] signature verification failed — check STRIPE_WEBHOOK_SECRET matches the Stripe endpoint");
    return NextResponse.json({ error: { message: "invalid signature" } }, { status: 400 });
  }

  if (!HANDLED.has(event.type)) {
    // ACK events we don't act on (Stripe sends many) so they aren't retried.
    return NextResponse.json({ received: true, ignored: event.type }, { status: 200 });
  }

  try {
    await handleEvent(event);
  } catch (err) {
    // A thrown error (e.g. a transient DB failure) returns 500 so Stripe retries;
    // the upserts are idempotent, so the retry re-applies the same state safely.
    return failed("handler_error", { stripeEventId: event.id, stripeEventType: event.type, cause: err });
  }

  return NextResponse.json({ received: true }, { status: 200 });
}

async function handleEvent(event: Stripe.Event): Promise<void> {
  switch (event.type) {
    case "checkout.session.completed": {
      const session = event.data.object as Stripe.Checkout.Session;
      // Only subscription-mode checkouts concern us; the session carries the
      // subscription id, so retrieve the full subscription to sync from.
      if (session.mode !== "subscription" || !session.subscription) return;
      const subId =
        typeof session.subscription === "string" ? session.subscription : session.subscription.id;
      const sub = await getStripe().subscriptions.retrieve(subId);
      if (await isCompanySubscription(sub)) {
        await syncCompanySubscriptionFromStripe(sub);
        return;
      }
      await syncSubscriptionFromStripe(sub, session);
      return;
    }
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted": {
      // NEVER sync from the event payload (security recon M1). Stripe does not
      // guarantee delivery order and retries failures for up to 3 days, so a
      // payload can be stale: a late `created` (status 'incomplete') arriving
      // after `updated` ('active') would lock a paying member out, and a retried
      // `updated` ('active') arriving after `deleted` would grant free Pro
      // forever (an 'active' row has no expiry and a deleted sub sends no more
      // events). Re-fetching makes every event apply Stripe's CURRENT state, so
      // order no longer matters. A deleted subscription is still retrievable
      // (status 'canceled'). A failed retrieve throws -> 500 -> Stripe retries.
      const payload = event.data.object as Stripe.Subscription;
      const sub = await getStripe().subscriptions.retrieve(payload.id);
      if (await isCompanySubscription(sub)) {
        await syncCompanySubscriptionFromStripe(sub);
        return;
      }
      await syncSubscriptionFromStripe(sub);
      return;
    }
  }
}

/** A company (B2B) licence subscription: tagged with metadata.company_id at
 *  creation, OR billed to a company's Stripe customer (security recon L2: a
 *  company subscription created in the Stripe dashboard without the metadata
 *  was previously misrouted to the B2C path and silently never synced). */
async function isCompanySubscription(sub: Stripe.Subscription): Promise<boolean> {
  if (sub.metadata?.company_id) return true;
  const cust = typeof sub.customer === "string" ? sub.customer : sub.customer?.id;
  return cust ? isCompanyStripeCustomer(cust) : false;
}
