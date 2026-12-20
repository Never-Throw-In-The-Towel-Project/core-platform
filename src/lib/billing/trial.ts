import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { DIRECT_COMPANY_ID } from "@/lib/tenant/constants";
import { TRIAL_DAYS } from "./plans";

export type TrialResult =
  | { ok: true }
  | { ok: false; reason: "not_eligible" | "already_used" | "already_subscribed" | "error" };

/**
 * Start the no-card, app-level 7-day Pro trial. No Stripe object, no card — just a
 * `trialing` entitlement in our DB. One trial per user EVER (guarded by
 * billing_customers.trial_started_at and enforced atomically in
 * public.start_app_trial), so a lapsed user never gets a second free trial.
 * Service-role only (members can't write these tables or call the function).
 *
 * Only Direct-company employees are B2C-gated, so only they are trial-eligible;
 * partner-company members and admins already have full access via the entitlement
 * resolver (rule 2), so a trial would be meaningless for them.
 */
export async function startAppTrial(params: {
  userId: string;
  companyId: string;
  role: string;
}): Promise<TrialResult> {
  if (params.role !== "employee" || params.companyId !== DIRECT_COMPANY_ID) {
    return { ok: false, reason: "not_eligible" };
  }

  // The eligibility re-check and both writes run atomically in the database
  // (public.start_app_trial, 20261217010000): a per-member lock, one trial ever,
  // and an insert that can NEVER overwrite an existing row — so a paid Stripe
  // subscription written by the webhook mid-grant is never replaced by a trial
  // (security recon L1). The old read-then-upsert here had exactly that race.
  const trialEnd = new Date(Date.now() + TRIAL_DAYS * 24 * 60 * 60 * 1000);
  const admin = createAdminClient();
  const { data, error } = await admin.rpc("start_app_trial", {
    p_user_id: params.userId,
    p_trial_end: trialEnd.toISOString(),
  });
  if (error) return { ok: false, reason: "error" };

  if (data === "already_used") return { ok: false, reason: "already_used" };
  if (data === "already_subscribed") return { ok: false, reason: "already_subscribed" };
  if (data !== "ok") return { ok: false, reason: "error" };
  return { ok: true };
}
