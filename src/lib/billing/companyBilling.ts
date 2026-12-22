import "server-only";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { DIRECT_COMPANY_ID } from "@/lib/tenant/constants";
import { notifyCompanyPastDue } from "@/lib/billing/notifications";
import type { CompanySubscription, CollectionMethod } from "@/types/database";

/**
 * HQ-side company-licence management (Phase 2 B2B). All service-role (the Admin
 * Centre is ntitt_admin-only; company_subscriptions is member-read-only).
 *
 *   B3 — complimentary ('comp') activation + revoke.
 *   B4 — PAID licensing via Stripe (invoice or card) + the webhook sync.
 *
 * The commercial terms (seats / per-head rate / interval) are OURS; we model them
 * in Stripe as a Price (unit_amount = per-head) × quantity (= seats). Entitlement
 * is granted by the resolver reading `status` / `grace_until`, synced from Stripe
 * ONLY via the webhook (lib caller: src/app/api/stripe/webhook).
 */

const CURRENCY = "gbp";
const INVOICE_DAYS_UNTIL_DUE = 30;
const GRACE_DAYS = 30;
const DAY_MS = 86_400_000;

// A lapse opens the 30-day grace window: a payment failure (past_due / unpaid), a
// cancellation, or a pause. For a cancellation the grace runs ON TOP of any paid
// period still left (the resolver also grants access through current_period_end). A
// manual revoke of a PAID licence uses cancel_at_period_end — never an immediate
// status flip — so it and the webhook never fight over grace; a comp revoke has no
// Stripe sub and stays immediate (status canceled, grace null, set directly). Kept
// in lockstep with resolveCompanyEntitlement's documented lapse list (past_due /
// unpaid / canceled / paused — entitlement.ts): 'paused' was previously missing
// here, so a paused subscription dropped employees to freemium with no grace.
const GRACE_STATUSES = new Set(["past_due", "unpaid", "canceled", "paused"]);

// Terminal Stripe statuses: a subscription in one of these is dead and sends no
// more meaningful events. Used to ignore a stale event arriving for a subscription
// our row has already replaced (see syncCompanySubscriptionFromStripe).
const TERMINAL_STRIPE_STATUSES = new Set(["canceled", "incomplete_expired"]);

export async function getCompanyLicence(companyId: string): Promise<CompanySubscription | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("company_subscriptions")
    .select("*")
    .eq("company_id", companyId)
    .maybeSingle();
  return (data as CompanySubscription | null) ?? null;
}

/**
 * Does this licence currently grant employees access? The company-side mirror of
 * resolveCompanyEntitlement (entitlement.ts) — kept inline so this module and its
 * unit tests don't pull the resolver's request-scoped import graph (the panel and
 * the HR licence card each inline the same check). Keep the three in lockstep.
 */
function companyLicenceHasLiveAccess(lic: CompanySubscription | null): boolean {
  if (!lic) return false;
  if (lic.status === "active" || lic.status === "trialing" || lic.status === "comp") return true;
  const now = Date.now();
  if (lic.status === "canceled" && lic.current_period_end && Date.parse(lic.current_period_end) > now) {
    return true;
  }
  return Boolean(lic.grace_until && Date.parse(lic.grace_until) > now);
}

export type CompanyTerms = {
  companyId: string;
  seats: number;
  perHeadPricePence: number;
  interval: "month" | "year";
  collectionMethod: CollectionMethod;
};

/** Shared validation. Returns an error code, or null when the terms are valid. */
function validateTerms(input: CompanyTerms): string | null {
  if (!input.companyId || input.companyId === DIRECT_COMPANY_ID) return "invalid_company";
  if (!Number.isInteger(input.seats) || input.seats <= 0) return "invalid_seats";
  if (!Number.isInteger(input.perHeadPricePence) || input.perHeadPricePence < 0) return "invalid_price";
  return null;
}

/**
 * Stop everything in Stripe that is billing a company, or could start to: expire
 * its open Checkout links, then cancel every live subscription on its customer
 * (not just the one on our row, so an orphan left by a failed supersede-cancel is
 * caught too). Links go first so none can be completed after we list the
 * subscriptions. Cancels IMMEDIATELY with no automatic refund, matching the
 * member-erasure path (erasure.ts). Safe to retry: a re-run only sees what's left.
 */
async function endCompanyStripeBilling(companyId: string, customerId: string): Promise<boolean> {
  try {
    const stripe = getStripe();
    for await (const session of stripe.checkout.sessions.list({ customer: customerId, status: "open", limit: 100 })) {
      await stripe.checkout.sessions.expire(session.id);
    }
    for await (const sub of stripe.subscriptions.list({ customer: customerId, limit: 100 })) {
      if (TERMINAL_STRIPE_STATUSES.has(sub.status as string)) continue;
      await stripe.subscriptions.cancel(sub.id);
    }
    return true;
  } catch (err) {
    // The customer itself is gone from Stripe (deleted in the dashboard, which
    // cancels its subscriptions): nothing left to bill, so this is success.
    const { code, param } = err as { code?: string; param?: string };
    if (code === "resource_missing" && param === "customer") return true;
    console.error("[company-billing] could not end Stripe billing", { companyId, customerId, cause: String(err) });
    return false;
  }
}

/**
 * Grant a company COMPLIMENTARY full access (status 'comp' — HQ's free grant, no
 * Stripe). Records the terms for a later paid conversion. Idempotent upsert;
 * clears any prior lapse so re-granting fully restores access.
 *
 * If the company has ever been set up in Stripe, its billing is ended FIRST and
 * the grant is refused if that fails: a 'comp' row must never sit on top of a
 * subscription that is still charging. The subscription id and period end are
 * cleared with it, so a later revoke takes the immediate no-Stripe path. The
 * customer id is kept for a later paid conversion.
 */
export async function grantCompLicence(input: CompanyTerms): Promise<{ ok: boolean; error?: string }> {
  const guard = validateTerms(input);
  if (guard) return { ok: false, error: guard };

  const admin = createAdminClient();
  // Read directly rather than via getCompanyLicence, which reports a failed read
  // as "no licence": here that would skip the Stripe cancellation.
  const { data: existing, error: readError } = await admin
    .from("company_subscriptions")
    .select("stripe_customer_id")
    .eq("company_id", input.companyId)
    .maybeSingle();
  if (readError) return { ok: false, error: readError.message };

  const customerId = (existing?.stripe_customer_id as string | null | undefined) ?? null;
  if (customerId && !(await endCompanyStripeBilling(input.companyId, customerId))) {
    return { ok: false, error: "stripe_cancel_failed" };
  }

  const { error } = await admin.from("company_subscriptions").upsert(
    {
      company_id: input.companyId,
      collection_method: input.collectionMethod,
      seats: input.seats,
      per_head_price_pence: input.perHeadPricePence,
      interval: input.interval,
      status: "comp",
      stripe_subscription_id: null,
      current_period_end: null,
      cancel_at_period_end: false,
      grace_until: null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "company_id" }
  );
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

/**
 * Revoke / cancel a company's licence.
 *   - A PAID (Stripe) licence is cancelled AT PERIOD END — employees keep access
 *     through the period they've paid for; the webhook syncs cancel_at_period_end
 *     now and the eventual 'canceled'.
 *   - A COMP grant (no Stripe) is revoked immediately → the resolver drops its
 *     employees to Freemium at once (account + data always kept).
 */
export async function revokeCompanyLicence(companyId: string): Promise<{ ok: boolean; error?: string }> {
  if (!companyId) return { ok: false, error: "invalid_company" };
  const lic = await getCompanyLicence(companyId);
  const admin = createAdminClient();

  if (lic?.stripe_subscription_id) {
    // If Stripe never records the cancellation, our DB must NOT claim it did: a
    // mismatched cancel_at_period_end would be silently reverted by the next
    // customer.subscription.updated webhook (Stripe still has it false), so the
    // admin's "cancelled" would quietly undo itself. Fail loud instead — surface
    // the error, change nothing, let the admin retry.
    try {
      await getStripe().subscriptions.update(lic.stripe_subscription_id, { cancel_at_period_end: true });
    } catch (err) {
      console.error("[company-billing] stripe cancel_at_period_end failed", { companyId, cause: String(err) });
      return { ok: false, error: "stripe_cancel_failed" };
    }
    const { error } = await admin
      .from("company_subscriptions")
      .update({ cancel_at_period_end: true, updated_at: new Date().toISOString() })
      .eq("company_id", companyId);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  }

  const { error } = await admin
    .from("company_subscriptions")
    .update({ status: "canceled", cancel_at_period_end: false, grace_until: null, updated_at: new Date().toISOString() })
    .eq("company_id", companyId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Stripe object creation + webhook sync (B4).
// ---------------------------------------------------------------------------

/** A per-company Price (unit_amount = per-head; quantity carries the seat count). */
async function createCompanyPrice(
  companyName: string,
  perHeadPricePence: number,
  interval: "month" | "year"
): Promise<string> {
  const price = await getStripe().prices.create({
    currency: CURRENCY,
    unit_amount: perHeadPricePence,
    recurring: { interval },
    product_data: { name: `NTITT Company Licence — ${companyName}` },
  });
  return price.id;
}

/** One Stripe Customer per company, carrying metadata.company_id. Reuses the id
 *  already on the licence row when present. */
async function ensureCompanyCustomer(companyId: string, companyName: string, billingEmail?: string): Promise<string> {
  const existing = (await getCompanyLicence(companyId))?.stripe_customer_id;
  if (existing) return existing;
  const customer = await getStripe().customers.create({
    name: companyName,
    email: billingEmail || undefined,
    metadata: { company_id: companyId },
  });
  return customer.id;
}

function stripeCustomerIdOf(sub: Stripe.Subscription): string | null {
  const c = sub.customer;
  if (!c) return null;
  return typeof c === "string" ? c : c.id;
}

/**
 * Map a Stripe company Subscription to the Stripe-DERIVED columns of our row
 * (never the commercial terms). Pure + testable. `prevGraceUntil` keeps an
 * already-open grace window from being reset by a repeat past_due event; a healthy
 * status clears it. current_period_end is read from the item (API 2026-11-18) with
 * a subscription-level fallback for an older-API payload.
 */
export function mapCompanyRowFromStripe(
  sub: Stripe.Subscription,
  prevGraceUntil: string | null
): {
  status: string;
  stripe_subscription_id: string;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
  grace_until: string | null;
  updated_at: string;
} {
  const item = sub.items?.data?.[0];
  const periodEnd =
    item?.current_period_end ??
    (sub as unknown as { current_period_end?: number | null }).current_period_end ??
    null;
  const status = sub.status as string;
  const grace_until = GRACE_STATUSES.has(status)
    ? (prevGraceUntil ?? new Date(Date.now() + GRACE_DAYS * DAY_MS).toISOString())
    : null;
  return {
    status,
    stripe_subscription_id: sub.id,
    current_period_end: periodEnd ? new Date(periodEnd * 1000).toISOString() : null,
    cancel_at_period_end: Boolean(sub.cancel_at_period_end),
    grace_until,
    updated_at: new Date().toISOString(),
  };
}

/** Resolve the company a subscription belongs to: metadata first, then the
 *  customer→row mapping. */
async function resolveCompanyId(sub: Stripe.Subscription): Promise<string | null> {
  const fromMeta = sub.metadata?.company_id;
  if (fromMeta) return fromMeta;
  const cust = stripeCustomerIdOf(sub);
  if (!cust) return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("company_subscriptions")
    .select("company_id")
    .eq("stripe_customer_id", cust)
    .maybeSingle();
  return (data?.company_id as string | undefined) ?? null;
}

/** Whether a Stripe customer belongs to a partner company's licence (used by
 *  the webhook to route a subscription that lacks metadata.company_id). */
export async function isCompanyStripeCustomer(customerId: string): Promise<boolean> {
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("company_subscriptions")
    .select("company_id")
    .eq("stripe_customer_id", customerId)
    .maybeSingle();
  // A lookup failure must not silently misroute a company licence onto the B2C
  // path: throw so the webhook returns 500 and Stripe retries.
  if (error) throw new Error(`company customer lookup failed: ${error.message}`);
  return Boolean(data);
}

/**
 * Sync a Stripe company Subscription into our row — the webhook's company path.
 * Updates ONLY the Stripe-derived columns, preserving the terms set at activation.
 * Idempotent (update by company_id). Returns ok:false (no throw) when the company
 * can't be resolved, so the webhook ACKs rather than looping.
 */
export async function syncCompanySubscriptionFromStripe(
  sub: Stripe.Subscription
): Promise<{ ok: boolean; reason?: string }> {
  const companyId = await resolveCompanyId(sub);
  if (!companyId) {
    console.error("[stripe/company-sync] could not resolve company_id", { subscription: sub.id });
    return { ok: false, reason: "no_company" };
  }

  const admin = createAdminClient();
  const { data: prev, error: prevError } = await admin
    .from("company_subscriptions")
    .select("status, grace_until, stripe_subscription_id")
    .eq("company_id", companyId)
    .maybeSingle();
  // Every guard below depends on this row, so never carry on without it: throw so
  // the webhook returns 500 and Stripe retries.
  if (prevError) throw new Error(`company_subscriptions lookup failed: ${prevError.message}`);
  const prevStatus = (prev?.status as string | null | undefined) ?? null;
  const prevSubId = (prev?.stripe_subscription_id as string | null | undefined) ?? null;

  // The row tracks exactly ONE current subscription per company. A terminal event
  // for a subscription that ISN'T the one on file is stale — we've already replaced
  // it, or dropped it when HQ granted complimentary access. Ignore it, or it would
  // overwrite the live row (or re-open access after a comp revoke) with the dead
  // sub's state. A live event for a different sub is the new one superseding the
  // old: apply it, then retire the old below.
  const isDifferentSub = Boolean(prevSubId && prevSubId !== sub.id);
  if (prev && prevSubId !== sub.id && TERMINAL_STRIPE_STATUSES.has(sub.status as string)) {
    return { ok: true, reason: "stale_subscription" };
  }

  // A complimentary grant only gives way to a subscription that is itself live
  // (HQ converting the company to paid). Anything else, such as a first payment
  // still 'incomplete', must not take employees' access away.
  if (prevStatus === "comp" && sub.status !== "active" && sub.status !== "trialing") {
    return { ok: true, reason: "comp_grant" };
  }

  const row = mapCompanyRowFromStripe(sub, (prev?.grace_until as string | null | undefined) ?? null);
  const cust = stripeCustomerIdOf(sub);
  const { error } = await admin
    .from("company_subscriptions")
    .update({ ...row, ...(cust ? { stripe_customer_id: cust } : {}) })
    .eq("company_id", companyId);
  if (error) throw new Error(`company_subscriptions update failed: ${error.message}`);

  // A new, live subscription has just superseded the one previously on file (an
  // invoice→card conversion, or a re-activation). The row now points at the new
  // sub, so cancel the old one in Stripe to stop it billing — its own cancellation
  // webhook then hits the stale-event guard above. Best-effort: a failure leaves an
  // orphaned sub but never blocks the valid new licence.
  if (isDifferentSub && prevSubId) {
    try {
      await getStripe().subscriptions.cancel(prevSubId);
    } catch (err) {
      console.error("[company-billing] failed to cancel superseded subscription", {
        companyId,
        superseded: prevSubId,
        current: sub.id,
        cause: String(err),
      });
    }
  }

  // Alert the company's billing contact once, on the transition INTO past_due
  // (B5). notifyCompanyPastDue degrades on its own, so the webhook still ACKs.
  if (prevStatus !== "past_due" && row.status === "past_due") {
    await notifyCompanyPastDue(companyId);
  }
  return { ok: true };
}

/**
 * Activate a PAID licence billed by INVOICE (Stripe send-invoice): create the
 * customer + price + subscription, and write the full row. send-invoice activates
 * immediately, so employees get access while the invoice is paid on terms.
 */
export async function activateInvoiceLicence(
  input: CompanyTerms & { companyName: string; billingEmail?: string }
): Promise<{ ok: boolean; error?: string }> {
  const guard = validateTerms(input);
  if (guard) return { ok: false, error: guard };

  // The subscription this one replaces, if the company was already licensed via
  // Stripe — retired after the new row is written (below).
  const previousSubId = (await getCompanyLicence(input.companyId))?.stripe_subscription_id ?? null;

  const customerId = await ensureCompanyCustomer(input.companyId, input.companyName, input.billingEmail);
  const priceId = await createCompanyPrice(input.companyName, input.perHeadPricePence, input.interval);
  const sub = await getStripe().subscriptions.create({
    customer: customerId,
    collection_method: "send_invoice",
    days_until_due: INVOICE_DAYS_UNTIL_DUE,
    items: [{ price: priceId, quantity: input.seats }],
    metadata: { company_id: input.companyId },
  });

  const admin = createAdminClient();
  const { error } = await admin.from("company_subscriptions").upsert(
    {
      company_id: input.companyId,
      collection_method: "invoice",
      seats: input.seats,
      per_head_price_pence: input.perHeadPricePence,
      interval: input.interval,
      stripe_customer_id: customerId,
      ...mapCompanyRowFromStripe(sub, null),
    },
    { onConflict: "company_id" }
  );
  if (error) return { ok: false, error: error.message };

  // Re-activation with new terms creates a NEW subscription; retire the one it
  // replaces so the company isn't billed twice. The row now holds the new sub id,
  // so the old sub's cancellation webhook hits the sync's stale-event guard.
  // Best-effort — an orphaned sub is better than failing a valid activation.
  if (previousSubId && previousSubId !== sub.id) {
    try {
      await getStripe().subscriptions.cancel(previousSubId);
    } catch (err) {
      console.error("[company-billing] failed to cancel superseded subscription", {
        companyId: input.companyId,
        superseded: previousSubId,
        current: sub.id,
        cause: String(err),
      });
    }
  }
  return { ok: true };
}

/**
 * Start a PAID licence billed by CARD: create a Checkout Session the company's
 * billing contact completes. Writes a pending ('incomplete') row carrying the
 * terms so the webhook activates it on checkout.session.completed. Returns the
 * Checkout URL for HQ to send on.
 */
export async function createCardCheckout(
  input: CompanyTerms & { companyName: string; billingEmail?: string; baseUrl: string }
): Promise<{ ok: boolean; url?: string; error?: string }> {
  const guard = validateTerms(input);
  if (guard) return { ok: false, error: guard };

  // Preserve a live licence while the card Checkout is pending. Marking the row
  // 'incomplete' here — BEFORE the company has even opened the Checkout link —
  // would drop every employee of an already-licensed company (comp / active /
  // in-grace) to freemium at once, and strand them there if the link is never
  // completed. So only mark the row pending when there's no live access to
  // protect; when there is, update just the terms + customer and leave the live
  // access columns for the webhook to advance once Checkout completes.
  const existing = await getCompanyLicence(input.companyId);
  const hasLiveAccess = companyLicenceHasLiveAccess(existing);

  const customerId = await ensureCompanyCustomer(input.companyId, input.companyName, input.billingEmail);
  const priceId = await createCompanyPrice(input.companyName, input.perHeadPricePence, input.interval);

  const admin = createAdminClient();
  const { error: upsertErr } = await admin.from("company_subscriptions").upsert(
    {
      company_id: input.companyId,
      collection_method: "card",
      seats: input.seats,
      per_head_price_pence: input.perHeadPricePence,
      interval: input.interval,
      stripe_customer_id: customerId,
      updated_at: new Date().toISOString(),
      ...(hasLiveAccess
        ? {}
        : { status: "incomplete", cancel_at_period_end: false, grace_until: null }),
    },
    { onConflict: "company_id" }
  );
  // Never send HQ a Checkout link whose terms we failed to record (security
  // recon L9): the webhook would then activate a licence with no matching row.
  if (upsertErr) return { ok: false, error: upsertErr.message };

  const session = await getStripe().checkout.sessions.create({
    mode: "subscription",
    customer: customerId,
    line_items: [{ price: priceId, quantity: input.seats }],
    subscription_data: { metadata: { company_id: input.companyId } },
    success_url: new URL(`/admin/companies/${input.companyId}?billing=success`, input.baseUrl).toString(),
    cancel_url: new URL(`/admin/companies/${input.companyId}?billing=cancelled`, input.baseUrl).toString(),
  });
  return { ok: true, url: session.url ?? undefined };
}
