import "server-only";
import { getStripe, isStripeConfigured } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";

export type EndBillingResult = { ok: true; hadCustomer: boolean } | { ok: false; reason: "lookup_failed" | "stripe_failed" };

/**
 * End ALL Stripe billing for a member before their account is erased (security
 * recon H2). Without this, deleting an account cascaded away billing_customers /
 * subscriptions — the ONLY link from the person to their Stripe customer — while
 * Stripe kept charging their card every period.
 *
 * Deleting the Stripe Customer cancels every subscription on it IMMEDIATELY (no
 * further charges, no automatic proration refund — decision D1; refunds are
 * handled manually on request) and removes the stored card and contact details
 * from Stripe, which also serves the erasure request itself.
 *
 * Fails CLOSED: if the member has a Stripe customer and we can't confirm it was
 * deleted, return ok:false so the caller ABORTS the account deletion. A member
 * with no Stripe customer (never reached Checkout — e.g. trial-only) needs
 * nothing from Stripe and returns ok:true even when Stripe isn't configured.
 */
export async function endStripeBillingForUser(userId: string): Promise<EndBillingResult> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("billing_customers")
    .select("stripe_customer_id")
    .eq("user_id", userId)
    .maybeSingle();
  if (error) {
    console.error("[billing/erasure] billing_customers lookup failed", { userId, cause: error.message });
    return { ok: false, reason: "lookup_failed" };
  }

  const customerId = (data?.stripe_customer_id as string | null | undefined) ?? null;
  if (!customerId) return { ok: true, hadCustomer: false };

  if (!isStripeConfigured()) {
    // A customer exists but we can't reach Stripe to stop the billing: refuse.
    console.error("[billing/erasure] member has a Stripe customer but Stripe is not configured", { userId });
    return { ok: false, reason: "stripe_failed" };
  }

  try {
    await getStripe().customers.del(customerId);
    return { ok: true, hadCustomer: true };
  } catch (err) {
    // Already gone in Stripe (deleted from the dashboard, or a retry after an
    // earlier attempt succeeded): nothing left to bill, so this is success.
    if ((err as { code?: string }).code === "resource_missing") {
      return { ok: true, hadCustomer: true };
    }
    console.error("[billing/erasure] stripe customers.del failed", { userId, customerId, cause: String(err) });
    return { ok: false, reason: "stripe_failed" };
  }
}
