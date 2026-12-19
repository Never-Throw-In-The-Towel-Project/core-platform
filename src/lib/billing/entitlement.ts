import "server-only";
import { cache } from "react";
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

/**
 * The current user's entitlement (see resolveMemberEntitlement for the rule).
 * cache()-wrapped so the (gated) layout, the page and any server action in the
 * same request share ONE lookup.
 */
export const getEntitlement = cache(async (): Promise<Entitlement> => {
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
});

/**
 * Page/layout guard for Pro features: bounce a freemium member to /upgrade.
 *
 * Called from the (gated) route-group layout AND at the top of every page in it
 * (security recon L6). The layout alone is not enough: Next.js keeps a shared
 * layout across soft navigations between its pages, so a trial or licence that
 * lapses mid-session would keep working until a hard reload. The page-level call
 * re-checks on every navigation; getEntitlement() is cached per request, so the
 * second call is free. `gatedPages.test.ts` fails CI if a page under (gated)
 * forgets it.
 */
export async function requireFullAccess(): Promise<void> {
  if ((await getEntitlement()) === "freemium") {
    redirect("/upgrade");
  }
}

/**
 * Server-action guard for Pro features (security recon H1 part B).
 *
 * A server action is its own public POST endpoint: the (gated) layout and page
 * checks never run for it, so every Pro action must check entitlement itself
 * (node_modules/next/dist/docs/app/guides/data-security.md, "A page-level
 * authentication check does not extend to the Server Actions defined within
 * it"). Returns a boolean rather than redirecting so each action can answer in
 * its own result shape (see UPGRADE_REQUIRED_STATE), and so the background
 * video-progress ping never navigates the member away.
 *
 * Call it AFTER the action's session check (an anonymous caller still goes to
 * /login as before) and BEFORE any parsing or database work. Every exported
 * action in the Pro modules is held to this by `proActions.inventory.test.ts`.
 */
export async function hasFullAccess(): Promise<boolean> {
  return (await getEntitlement()) === "full";
}

/** What a Pro action tells a member whose plan doesn't include it. Neutral
 *  wording: it covers a Direct member without Pro AND a partner employee whose
 *  company licence has lapsed; /upgrade shows each of them the right next step. */
export const UPGRADE_REQUIRED_MESSAGE =
  "Your plan doesn't include this right now. Visit the Upgrade page to see your options.";

/** UPGRADE_REQUIRED_MESSAGE in the RoutineActionState shape most Pro actions return. */
export const UPGRADE_REQUIRED_STATE = { status: "error", message: UPGRADE_REQUIRED_MESSAGE } as const;
