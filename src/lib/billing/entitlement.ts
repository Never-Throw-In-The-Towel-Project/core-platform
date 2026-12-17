import "server-only";
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { DIRECT_COMPANY_ID } from "@/lib/tenant/constants";
import type { Profile, Subscription, CompanySubscription } from "@/types/database";

/**
 * The single source of truth for B2C feature access. See docs/SUBSCRIPTIONS_PLAN.md.
 *
 * `full`     — everything.
 * `freemium` — the allowlist only (Get Support + Events); Pro features bounce to
 *              /upgrade.
 */
export type Entitlement = "full" | "freemium";

/**
 * Pure entitlement rule (unit-tested). The partner-safety rule (#2) is the one
 * that must never regress: gating applies ONLY to Direct-company members. Staff
 * and partner-company members always have full access, so turning gating on can
 * never lock them out.
 */
export function resolveEntitlement(
  profile: Pick<Profile, "role" | "company_id">,
  sub: Pick<Subscription, "status" | "trial_end" | "current_period_end"> | null
): Entitlement {
  if (profile.role === "ntitt_admin") return "full"; // staff
  if (profile.company_id !== DIRECT_COMPANY_ID) return "full"; // partner — company-paid
  if (!sub) return "freemium";

  const now = Date.now();
  if (sub.status === "active") return "full";
  if (sub.status === "trialing" && sub.trial_end && Date.parse(sub.trial_end) > now) return "full";
  // Cancelled but paid through the end of the period keeps access until then.
  if (sub.status === "canceled" && sub.current_period_end && Date.parse(sub.current_period_end) > now) {
    return "full";
  }
  return "freemium";
}

/**
 * Pure company-entitlement rule (unit-tested) — Phase 2 B2B. A partner company's
 * licence decides access for ALL its members. Fail-CLOSED: no licence row ⇒ the
 * company isn't paying ⇒ its employees are freemium (HQ activates a licence, or a
 * deliberate `comp` grant, to turn access on). `active`/`trialing`/`comp` → full;
 * a cancelled licence paid through the period, or any lapse still inside the grace
 * window the webhook stamped on `grace_until`, keeps employees on full access.
 */
export function resolveCompanyEntitlement(
  sub: Pick<CompanySubscription, "status" | "current_period_end" | "grace_until"> | null
): Entitlement {
  if (!sub) return "freemium"; // no licence configured — fail closed

  if (sub.status === "active" || sub.status === "trialing" || sub.status === "comp") return "full";

  const now = Date.now();
  // Cancelled but paid through the end of the period keeps access until then.
  if (sub.status === "canceled" && sub.current_period_end && Date.parse(sub.current_period_end) > now) {
    return "full";
  }
  // Any lapse (past_due / canceled / unpaid / paused) within the grace window the
  // webhook stamped keeps the company's employees full; after it, freemium.
  if (sub.grace_until && Date.parse(sub.grace_until) > now) return "full";

  return "freemium";
}

/**
 * The complete per-member decision (pure, unit-tested): staff → full; a
 * partner-company member follows their EMPLOYER's licence (their own personal
 * subscription, if any, is ignored); a Direct member follows their own
 * subscription.
 *
 * DATABASE MIRROR: public.has_full_access() (migration
 * 20261217000000_entitlement_rls.sql) implements this same rule in SQL so RLS
 * enforces the paywall even when this app code is bypassed. Both are driven by
 * the shared case table supabase/tests/entitlement_cases.json (vitest:
 * entitlement.parity.test.ts; SQL: the migration harness), so a change to one
 * that isn't made to the other fails CI.
 */
export function resolveMemberEntitlement(
  profile: Pick<Profile, "role" | "company_id">,
  ownSub: Pick<Subscription, "status" | "trial_end" | "current_period_end"> | null,
  companySub: Pick<CompanySubscription, "status" | "current_period_end" | "grace_until"> | null
): Entitlement {
  if (profile.role === "ntitt_admin") return "full";
  if (profile.company_id !== DIRECT_COMPANY_ID) return resolveCompanyEntitlement(companySub);
  return resolveEntitlement(profile, ownSub);
}

/** The current user's entitlement (see resolveMemberEntitlement for the rule). */
export async function getEntitlement(): Promise<Entitlement> {
  const profile = await getProfile();
  if (profile.role === "ntitt_admin") return "full"; // staff — never gated

  if (profile.company_id !== DIRECT_COMPANY_ID) {
    // Partner company — employer-paid licensing. The company's licence decides
    // access for every member. Read it with the SERVICE-ROLE client: employees
    // have no RLS read on company_subscriptions, so billing stays invisible to them.
    const admin = createAdminClient();
    const { data } = await admin
      .from("company_subscriptions")
      .select("status, current_period_end, grace_until")
      .eq("company_id", profile.company_id)
      .maybeSingle();
    return resolveMemberEntitlement(profile, null, (data as CompanySubscription | null) ?? null);
  }

  // Direct (B2C) — the member's own subscription.
  const supabase = await createClient();
  const { data } = await supabase
    .from("subscriptions")
    .select("status, trial_end, current_period_end")
    .eq("user_id", profile.id)
    .maybeSingle();
  return resolveMemberEntitlement(profile, (data as Subscription | null) ?? null, null);
}

/**
 * Page/layout guard for Pro features: bounce a freemium member to /upgrade.
 * Called from the (gated) route-group layout so EVERY Pro page is covered without
 * per-page guards, and reliably on soft navigation (a freemium member entering
 * the gated subtree from an allowed page re-renders this layout).
 */
export async function requireFullAccess(): Promise<void> {
  if ((await getEntitlement()) === "freemium") {
    redirect("/upgrade");
  }
}
