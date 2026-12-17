"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { verifySession, getProfile } from "@/lib/auth/dal";
import { getStripe } from "@/lib/stripe/client";
import {
  getOrCreateCustomer,
  getExistingCustomerId,
  hasLiveStripeSubscription,
  checkoutIdempotencyKey,
} from "@/lib/billing/checkout";
import { startAppTrial } from "@/lib/billing/trial";
import { proPriceId, type BillingInterval } from "@/lib/billing/plans";
import { DIRECT_COMPANY_ID } from "@/lib/tenant/constants";

/**
 * Only Direct-company members self-pay. Everyone else — partner-company members,
 * hr_admins, ntitt_admins — already has full access via the entitlement resolver,
 * so a personal Stripe subscription would charge them for access they already have.
 * The Settings UI hides the buttons from them; this is the matching server-side
 * guard, since a server action is callable by any authenticated same-origin user.
 */
async function isDirectSelfPayMember(): Promise<boolean> {
  const profile = await getProfile();
  return profile.role === "employee" && profile.company_id === DIRECT_COMPANY_ID;
}

/**
 * Billing server actions, wired to the Settings → Billing forms.
 *   - startTrial: grants the no-card app-level trial (no Stripe).
 *   - createCheckout: converts to paid via hosted Stripe Checkout.
 *   - openBillingPortal: Stripe Customer Portal for card/cancel/plan-switch.
 * Entitlement itself is granted by the webhook (lib/billing/sync.ts), never here.
 */

/** Start the 7-day no-card trial, then return to Settings showing Pro access. */
export async function startTrial(): Promise<void> {
  const profile = await getProfile();
  await startAppTrial({ userId: profile.id, companyId: profile.company_id, role: profile.role });
  revalidatePath("/home");
  revalidatePath("/settings");
  redirect("/settings?billing=trial");
}

/** Convert to paid: create a subscription Checkout Session and redirect to it. */
export async function createCheckout(formData: FormData): Promise<void> {
  const interval: BillingInterval = formData.get("interval") === "year" ? "year" : "month";
  const session = await verifySession();
  if (!(await isDirectSelfPayMember())) {
    // Not a self-pay member — they already have full access; don't charge them.
    redirect("/settings");
    return;
  }
  // Already subscribed (or a payment is pending/failed on a live subscription)?
  // Manage THAT subscription in the Portal; never open a second one, which would
  // double-bill the member (security recon M2). Server-side, so a double-click,
  // a second tab or a hand-crafted POST can't get past it.
  if (await hasLiveStripeSubscription(session.userId)) {
    await redirectToBillingPortal(session.userId);
    return;
  }

  const priceId = proPriceId(interval);
  const base = process.env.NEXT_PUBLIC_SITE_URL;
  if (!priceId || !base) {
    redirect("/settings?billing=unavailable");
    return;
  }

  const customerId = await getOrCreateCustomer(session.userId, session.email ?? undefined);
  const checkout = await getStripe().checkout.sessions.create(
    {
      mode: "subscription",
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      // Both carry the user id so the webhook maps the resulting subscription back.
      client_reference_id: session.userId,
      subscription_data: { metadata: { user_id: session.userId } },
      success_url: new URL("/settings?billing=success", base).toString(),
      cancel_url: new URL("/settings?billing=cancelled", base).toString(),
    },
    // A double-click / second tab inside the same minute reuses this session.
    { idempotencyKey: checkoutIdempotencyKey(session.userId, interval) }
  );

  if (checkout.url) {
    redirect(checkout.url);
  }
  redirect("/settings?billing=unavailable");
}

/** Open the Stripe Customer Portal (manage card / cancel / switch plan). */
export async function openBillingPortal(): Promise<void> {
  const session = await verifySession();
  await redirectToBillingPortal(session.userId);
}

/** Redirect the member to their own Billing Portal (their customer id is looked
 *  up server-side from their session — never taken from the client). */
async function redirectToBillingPortal(userId: string): Promise<void> {
  const base = process.env.NEXT_PUBLIC_SITE_URL;
  const customerId = await getExistingCustomerId(userId);
  if (!customerId || !base) {
    redirect("/settings?billing=unavailable");
    return;
  }

  const portal = await getStripe().billingPortal.sessions.create({
    customer: customerId,
    return_url: new URL("/settings", base).toString(),
  });
  redirect(portal.url);
}
