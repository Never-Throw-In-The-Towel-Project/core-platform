import "server-only";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Stripe Customer mapping helpers for the checkout flow. One Stripe Customer per
 * user, recorded in billing_customers (service-role) so every later webhook event
 * resolves back to the user. Hosted Checkout + the Billing Portal are both
 * server-created redirects, so no publishable key / Stripe.js is involved.
 */

/** The user's existing Stripe customer id, or null — never creates one. */
export async function getExistingCustomerId(userId: string): Promise<string | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("billing_customers")
    .select("stripe_customer_id")
    .eq("user_id", userId)
    .maybeSingle();
  return (data?.stripe_customer_id as string | null | undefined) ?? null;
}

/** Get the user's Stripe customer id, creating + persisting one if absent. The
 *  customer carries metadata.user_id so webhook events map back without a lookup.
 *
 *  The create carries a per-user Stripe idempotency key (security recon M2/L9):
 *  two concurrent checkouts (double-click, two tabs) get the SAME customer rather
 *  than two, and if persisting the mapping fails, a retry within Stripe's 24h
 *  idempotency window recovers that same customer instead of orphaning it. */
export async function getOrCreateCustomer(userId: string, email: string | undefined): Promise<string> {
  const existing = await getExistingCustomerId(userId);
  if (existing) return existing;

  const customer = await getStripe().customers.create(
    { email: email || undefined, metadata: { user_id: userId } },
    { idempotencyKey: `ntitt-customer-${userId}` }
  );

  const admin = createAdminClient();
  const { error } = await admin
    .from("billing_customers")
    .upsert(
      { user_id: userId, stripe_customer_id: customer.id, updated_at: new Date().toISOString() },
      { onConflict: "user_id" }
    );
  // Never hand back a customer we failed to record: the caller would start a
  // Checkout we can't reliably map. Retrying is safe (idempotency key above).
  if (error) throw new Error(`billing_customers upsert failed: ${error.message}`);
  return customer.id;
}

/** Stripe statuses of a subscription that is still alive — paying, or with a
 *  payment pending/failed but recoverable. Such a member must manage that
 *  subscription in the Billing Portal, never start a second one. */
const LIVE_STRIPE_STATUSES = new Set(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"]);

/** Whether the member already has a live Stripe subscription (security recon
 *  M2: a second Checkout would double-bill them). Throws on a lookup failure so
 *  the caller fails CLOSED (no Checkout) rather than risking a duplicate. */
export async function hasLiveStripeSubscription(userId: string): Promise<boolean> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("subscriptions")
    .select("source, status")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) throw new Error(`subscriptions lookup failed: ${error.message}`);
  return data?.source === "stripe" && LIVE_STRIPE_STATUSES.has(data.status as string);
}

/** One Checkout per member per interval per minute: a double-click or a second
 *  tab inside that window gets the SAME Checkout Session back from Stripe rather
 *  than a second one (pure + testable). */
export function checkoutIdempotencyKey(userId: string, interval: string, nowMs: number = Date.now()): string {
  return `ntitt-checkout-${userId}-${interval}-${Math.floor(nowMs / 60_000)}`;
}
