"use server";

import { revalidatePath } from "next/cache";
import { requireNtittAdmin } from "@/lib/auth/dal";
import { grantCompLicence, revokeCompanyLicence } from "@/lib/billing/companyBilling";
import type { CollectionMethod } from "@/types/database";

/**
 * Admin Centre › Companies › Billing actions (Phase 2 B2B — B3). ntitt_admin only
 * (re-asserted here; the /admin layout also guards). B3 covers complimentary
 * activation + revoke; paid Stripe billing (invoice/card) arrives in B4.
 */

function parseInterval(v: FormDataEntryValue | null): "month" | "year" {
  return v === "year" ? "year" : "month";
}
function parseMethod(v: FormDataEntryValue | null): CollectionMethod {
  return v === "card" ? "card" : "invoice";
}

/** Grant (or update) a company's complimentary full-access licence. */
export async function grantComplimentaryAccess(formData: FormData): Promise<void> {
  await requireNtittAdmin();
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) return;

  const seats = Math.trunc(Number(formData.get("seats")));
  // The form collects a friendly pounds value; store integer pence.
  const perHeadPricePence = Math.round(Number(formData.get("perHeadPricePounds") ?? 0) * 100);
  const interval = parseInterval(formData.get("interval"));
  const collectionMethod = parseMethod(formData.get("collectionMethod"));

  await grantCompLicence({ companyId, seats, perHeadPricePence, interval, collectionMethod });
  revalidatePath(`/admin/companies/${companyId}`);
}

/** Revoke a company's licence → its employees drop to Freemium. */
export async function revokeCompanyAccess(formData: FormData): Promise<void> {
  await requireNtittAdmin();
  const companyId = String(formData.get("companyId") ?? "");
  if (!companyId) return;

  await revokeCompanyLicence(companyId);
  revalidatePath(`/admin/companies/${companyId}`);
}
