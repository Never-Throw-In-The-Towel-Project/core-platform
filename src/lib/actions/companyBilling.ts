"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { requireNtittAdmin } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import {
  grantCompLicence,
  revokeCompanyLicence,
  activateInvoiceLicence,
  createCardCheckout,
  type CompanyTerms,
} from "@/lib/billing/companyBilling";
import type { CollectionMethod } from "@/types/database";

/**
 * Admin Centre › Companies › Billing actions (Phase 2 B2B). ntitt_admin only
 * (re-asserted here; the /admin layout also guards).
 *   - grantComplimentaryAccess — free 'comp' grant (B3); ends any Stripe billing first.
 *   - activateInvoiceAccess / startCardCheckout — paid Stripe licences (B4).
 *   - revokeCompanyAccess — cancel (at period end for paid; immediate for comp).
 */

function parseInterval(v: FormDataEntryValue | null): "month" | "year" {
  return v === "year" ? "year" : "month";
}
function parseMethod(v: FormDataEntryValue | null): CollectionMethod {
  return v === "card" ? "card" : "invoice";
}

/** Shared term parsing: seats + pounds→pence + interval + method. */
function parseTerms(formData: FormData): Omit<CompanyTerms, "companyId"> {
  return {
    seats: Math.trunc(Number(formData.get("seats"))),
    perHeadPricePence: Math.round(Number(formData.get("perHeadPricePounds") ?? 0) * 100),
    interval: parseInterval(formData.get("interval")),
    collectionMethod: parseMethod(formData.get("collectionMethod")),
  };
}

/** The company's name + a billing email (its support contact) for Stripe. */
async function loadCompany(companyId: string): Promise<{ name: string; email?: string } | null> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("companies")
    .select("name, support_contact_email")
    .eq("id", companyId)
    .maybeSingle();
  if (!data) return null;
  return { name: data.name as string, email: (data.support_contact_email as string | null) ?? undefined };
}

/** Grant (or update) a company's complimentary full-access licence. */
export async function grantComplimentaryAccess(formData: FormData): Promise<void> {
  await requireNtittAdmin();
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) return;

  const res = await grantCompLicence({ companyId, ...parseTerms(formData) });
  revalidatePath(`/admin/companies/${companyId}`);
  // Always say which way it went: a failed grant can mean the company is still
  // being billed (see grantCompLicence).
  redirect(`/admin/companies/${companyId}?billing=${res.ok ? "comp_granted" : "comp_failed"}`);
}

/** Activate a paid licence billed by invoice (Stripe send-invoice). */
export async function activateInvoiceAccess(formData: FormData): Promise<void> {
  await requireNtittAdmin();
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) return;

  const company = await loadCompany(companyId);
  if (!company) {
    redirect(`/admin/companies/${companyId}?billing=unavailable`);
    return;
  }
  await activateInvoiceLicence({
    companyId,
    ...parseTerms(formData),
    companyName: company.name,
    billingEmail: company.email,
  });
  revalidatePath(`/admin/companies/${companyId}`);
}

/** Start a paid licence billed by card: redirect HQ to the Stripe Checkout. */
export async function startCardCheckout(formData: FormData): Promise<void> {
  await requireNtittAdmin();
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) return;

  const base = process.env.NEXT_PUBLIC_SITE_URL;
  const company = await loadCompany(companyId);
  if (!company || !base) {
    redirect(`/admin/companies/${companyId}?billing=unavailable`);
    return;
  }
  const res = await createCardCheckout({
    companyId,
    ...parseTerms(formData),
    companyName: company.name,
    billingEmail: company.email,
    baseUrl: base,
  });
  redirect(res.ok && res.url ? res.url : `/admin/companies/${companyId}?billing=unavailable`);
}

/** Revoke a company's licence. */
export async function revokeCompanyAccess(formData: FormData): Promise<void> {
  await requireNtittAdmin();
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) return;

  const res = await revokeCompanyLicence(companyId);
  revalidatePath(`/admin/companies/${companyId}`);
  // A failed Stripe cancel changes nothing in our DB (see revokeCompanyLicence) —
  // tell the admin rather than letting it look done when it isn't.
  if (!res.ok) {
    redirect(`/admin/companies/${companyId}?billing=revoke_failed`);
  }
}
