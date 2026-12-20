import "server-only";
import type Stripe from "stripe";
import { createAdminClient } from "@/lib/supabase/admin";
import { proPriceId } from "@/lib/billing/plans";

/**
 * Stripe → our DB subscription-state sync. The webhook (src/app/api/stripe/
 * webhook) is the ONLY caller; writes go through the service-role admin client
 * (RLS bypass) because `subscriptions` / `billing_customers` are member-read-only.
 *
 * The mapping functions are pure + unit-tested. Note the API-version detail: in
 * Stripe API 2026-11-18 `current_period_end` lives on the subscription ITEM, not
 * the subscription, so we read it from items.data[0].
 */

/** Stripe statuses of a dead subscription: it sends no further meaningful events
 *  and grants nothing. */
const TERMINAL_STATUSES = new Set(["canceled", "incomplete_expired"]);

/** Is this one of the two Pro prices (monthly / annual) configured for this
 *  environment? Only these may GRANT Pro (security recon L2). Pure + testable. */
export function isProPrice(priceId: string | null | undefined): boolean {
  if (!priceId) return false;
  return priceId === proPriceId("month") || priceId === proPriceId("year");
}

/** Resolve our internal user id. Prefer the metadata we attach at Checkout (on
 *  both the subscription and the session), then the session's client_reference_id. */
export function resolveUserIdFromObjects(
  sub: Stripe.Subscription | null,
  session?: Stripe.Checkout.Session | null
): string | null {
  const fromSub = sub?.metadata?.user_id;
  if (fromSub) return fromSub;
  const fromSessionMeta = session?.metadata?.user_id;
  if (fromSessionMeta) return fromSessionMeta;
  const ref = session?.client_reference_id;
  if (ref) return ref;
  return null;
}

function stripeCustomerId(sub: Stripe.Subscription): string | null {
  const c = sub.customer;
  if (!c) return null;
  return typeof c === "string" ? c : c.id;
}

/** Map a Stripe Subscription to our `subscriptions` row. Pure + testable. */
export function mapSubscriptionToRow(sub: Stripe.Subscription, userId: string) {
  const item = sub.items?.data?.[0];
  // current_period_end is on the ITEM in Stripe API 2026-11-18 (our pinned SDK
  // version), but on the SUBSCRIPTION itself in older versions — which is what a
  // webhook configured on an older account API version (e.g. 2025-12-15) sends in
  // its event payload. Read whichever is present so the renewal date populates
  // regardless of the sending version.
  const periodEnd =
    item?.current_period_end ??
    (sub as unknown as { current_period_end?: number | null }).current_period_end ??
    null;
  return {
    user_id: userId,
    source: "stripe" as const,
    status: sub.status as string,
    tier: "pro" as const,
    price_id: item?.price?.id ?? null,
    stripe_subscription_id: sub.id,
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    trial_end: sub.trial_end ? new Date(sub.trial_end * 1000).toISOString() : null,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    updated_at: new Date().toISOString(),
  };
}

/**
 * Upsert the authoritative subscription state for a Stripe subscription. Keeps
 * the customer→user mapping current (preserving trial_started_at) and upserts the
 * single per-user `subscriptions` row. Idempotent (upsert by user_id), so a Stripe
 * retry is safe. The caller passes the subscription as Stripe holds it NOW (the
 * webhook re-fetches it), so event order can't regress state. Returns ok:false
 * (without throwing) when the subscription can't be mapped to a user or isn't on
 * a Pro price, so the webhook ACKs rather than looping forever.
 */
export async function syncSubscriptionFromStripe(
  sub: Stripe.Subscription,
  session?: Stripe.Checkout.Session | null
): Promise<{ ok: boolean; reason?: string }> {
  const admin = createAdminClient();
  const cust = stripeCustomerId(sub);

  let userId = resolveUserIdFromObjects(sub, session);
  if (!userId && cust) {
    const { data, error } = await admin
      .from("billing_customers")
      .select("user_id")
      .eq("stripe_customer_id", cust)
      .maybeSingle();
    // A failed lookup must not be mistaken for "unmappable" (which ACKs and drops
    // the event for good): throw so the webhook 500s and Stripe retries.
    if (error) throw new Error(`billing_customers lookup failed: ${error.message}`);
    userId = (data?.user_id as string | undefined) ?? null;
  }
  if (!userId) {
    // PII-free log (ids only); ACK so Stripe stops retrying an unmappable event.
    console.error("[stripe/sync] could not resolve user_id", { subscription: sub.id, customer: cust });
    return { ok: false, reason: "no_user" };
  }

  const row = mapSubscriptionToRow(sub, userId);

  // L2 — only a Pro price may GRANT Pro. Any other price on this Stripe account
  // (a company licence price, a dashboard-created test price, a plan the Portal
  // shouldn't offer) must not become a Pro entitlement. Revocations still apply:
  // a terminal status only ever REMOVES access, so it is always safe to record.
  if (!isProPrice(row.price_id) && !TERMINAL_STATUSES.has(row.status)) {
    console.error("[stripe/sync] subscription is not on a configured Pro price; not granting", {
      subscription: sub.id,
      price: row.price_id,
    });
    return { ok: false, reason: "unknown_price" };
  }

  // M1 — the row tracks exactly ONE current subscription per user. A terminal
  // event for a DIFFERENT subscription than the one on file is a dead, superseded
  // sub (e.g. an old one finally cancelling): it must not overwrite the member's
  // live row. (A different sub that is LIVE is a genuine replacement — applied.)
  const { data: current, error: currentErr } = await admin
    .from("subscriptions")
    .select("stripe_subscription_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (currentErr) throw new Error(`subscriptions read failed: ${currentErr.message}`);
  const currentSubId = (current?.stripe_subscription_id as string | null | undefined) ?? null;
  if (currentSubId && currentSubId !== sub.id && TERMINAL_STATUSES.has(row.status)) {
    return { ok: true, reason: "stale_subscription" };
  }

  if (cust) {
    // Upsert ONLY the columns we own here so trial_started_at is preserved.
    const { error } = await admin
      .from("billing_customers")
      .upsert(
        { user_id: userId, stripe_customer_id: cust, updated_at: new Date().toISOString() },
        { onConflict: "user_id" }
      );
    if (error) throw new Error(`billing_customers upsert failed: ${error.message}`);
  }

  const { error } = await admin.from("subscriptions").upsert(row, { onConflict: "user_id" });
  if (error) throw new Error(`subscriptions upsert failed: ${error.message}`);

  return { ok: true };
}
