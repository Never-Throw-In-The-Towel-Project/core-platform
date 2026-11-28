import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { DIRECT_COMPANY_ID } from "@/lib/tenant/constants";
import type { CompanySubscription, CollectionMethod } from "@/types/database";

/**
 * HQ-side company-licence management (Phase 2 B2B — B3). All service-role (the
 * Admin Centre is ntitt_admin-only; company_subscriptions is member-read-only).
 *
 * B3 ships the COMPLIMENTARY ('comp') activation + revoke — enough for HQ to turn
 * a partner company's access on (pilots / grandfathered partners) and off. It
 * records the intended commercial terms (seats / per-head rate / interval /
 * method) so that converting a comp grant to a PAID Stripe subscription (invoice
 * or card) in B4 reuses them. The live Stripe object creation + webhook sync are
 * B4; nothing here touches Stripe.
 */

export async function getCompanyLicence(companyId: string): Promise<CompanySubscription | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("company_subscriptions")
    .select("*")
    .eq("company_id", companyId)
    .maybeSingle();
  return (data as CompanySubscription | null) ?? null;
}

export type CompanyTerms = {
  companyId: string;
  seats: number;
  perHeadPricePence: number;
  interval: "month" | "year";
  collectionMethod: CollectionMethod;
};

/**
 * Grant a company COMPLIMENTARY full access (status 'comp' — HQ's free grant, no
 * Stripe). Records the intended terms for a later paid conversion. Idempotent
 * upsert by company_id; clears any prior lapse (grace/cancel) so re-granting fully
 * restores access. Rejects the DIRECT (B2C) company — its members are billed
 * individually (the DB CHECK enforces this too).
 */
export async function grantCompLicence(input: CompanyTerms): Promise<{ ok: boolean; error?: string }> {
  if (!input.companyId || input.companyId === DIRECT_COMPANY_ID) return { ok: false, error: "invalid_company" };
  if (!Number.isInteger(input.seats) || input.seats <= 0) return { ok: false, error: "invalid_seats" };
  if (!Number.isInteger(input.perHeadPricePence) || input.perHeadPricePence < 0) {
    return { ok: false, error: "invalid_price" };
  }

  const admin = createAdminClient();
  const { error } = await admin.from("company_subscriptions").upsert(
    {
      company_id: input.companyId,
      collection_method: input.collectionMethod,
      seats: input.seats,
      per_head_price_pence: input.perHeadPricePence,
      interval: input.interval,
      status: "comp",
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
 * Revoke a company's licence: status 'canceled', no grace, so the resolver drops
 * its employees to Freemium immediately (account + data always kept). A real
 * Stripe subscription is torn down in B4; a comp grant has no Stripe object, so
 * this DB update is the whole revoke for B3.
 */
export async function revokeCompanyLicence(companyId: string): Promise<{ ok: boolean; error?: string }> {
  if (!companyId) return { ok: false, error: "invalid_company" };
  const admin = createAdminClient();
  const { error } = await admin
    .from("company_subscriptions")
    .update({
      status: "canceled",
      cancel_at_period_end: false,
      grace_until: null,
      updated_at: new Date().toISOString(),
    })
    .eq("company_id", companyId);
  if (error) return { ok: false, error: error.message };
  return { ok: true };
}
