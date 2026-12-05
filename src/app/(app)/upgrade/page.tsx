import Link from "next/link";
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { DIRECT_COMPANY_ID } from "@/lib/tenant/constants";
import { getEntitlement } from "@/lib/billing/entitlement";
import { startTrial, createCheckout, openBillingPortal } from "@/lib/actions/billing";
import { PRO_MONTHLY_PENCE, PRO_ANNUAL_PENCE, TRIAL_DAYS } from "@/lib/billing/plans";
import type { BillingCustomer, Subscription } from "@/types/database";

function gbp(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

const PRIMARY =
  "bg-brand-accent px-4 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground";
const SECONDARY = "border border-rule-border px-4 py-2.5 text-sm font-semibold hover:bg-foreground/[0.03]";

/**
 * Shown to a partner-company member whose EMPLOYER licence has lapsed or isn't set
 * up (Phase 2 B2B). Access is employer/HQ-managed, so there's nothing for them to
 * buy — an informational page, with Get Support + Events (the free allowlist) still
 * reachable. Never redirect these members to /home: the gate would bounce them
 * straight back here in a loop.
 */
function CompanyAccessPaused() {
  return (
    <div data-surface="ink" className="min-h-full bg-background text-foreground">
      <main className="mx-auto max-w-xl px-6 py-12">
        <h1 className="text-3xl font-extrabold tracking-tight">Your organisation&apos;s access is paused</h1>
        <p className="mt-3 text-sm text-muted">
          Your full NTITT access is provided through your organisation, and it&apos;s currently paused. Please
          contact your workspace administrator or the NTITT team to restore it — your account and all your data are
          kept exactly as they are.
        </p>
        <div className="mt-10 border-t border-rule-hairline pt-6">
          <p className="text-xs text-muted">In the meantime you can still:</p>
          <div className="mt-3 flex flex-wrap gap-4">
            <span className="self-center text-xs text-muted">
              Use <strong className="text-foreground">Get support</strong> — it&apos;s always in the menu above.
            </span>
            <Link href="/events" className="inline-flex pointer-coarse:min-h-10 items-center text-xs font-extrabold uppercase tracking-wide text-brand-accent-deep">
              View events →
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}

/**
 * The paywall. Where the (gated) layout sends freemium members. Full-access members
 * never see it (redirected home). A Direct member gets the B2C upgrade/trial flow; a
 * partner-company member gets the employer-licence "paused" page above.
 */
export default async function UpgradePage() {
  const profile = await getProfile();
  if ((await getEntitlement()) === "full") redirect("/home");

  // Partner-company member → employer-managed; no self-pay. ntitt_admins are never
  // freemium, so only Direct employees fall through to the B2C paywall below.
  const isDirect = profile.role === "employee" && profile.company_id === DIRECT_COMPANY_ID;
  if (!isDirect) return <CompanyAccessPaused />;

  const supabase = await createClient();
  const [{ data: bcData }, { data: subData }] = await Promise.all([
    supabase.from("billing_customers").select("trial_started_at").eq("user_id", profile.id).maybeSingle(),
    supabase.from("subscriptions").select("status").eq("user_id", profile.id).maybeSingle(),
  ]);
  const trialUsed = Boolean((bcData as Pick<BillingCustomer, "trial_started_at"> | null)?.trial_started_at);
  // A past_due member is freemium (the resolver drops them here), but they're a
  // paying customer whose card failed — so they get a "fix your card" prompt, not
  // a fresh trial/upsell. Stripe retries the charge automatically in the meantime.
  const pastDue = (subData as Pick<Subscription, "status"> | null)?.status === "past_due";

  return (
    <div data-surface="ink" className="min-h-full bg-background text-foreground">
      <main className="mx-auto max-w-xl px-6 py-12">
        <h1 className="text-3xl font-extrabold tracking-tight">
          {pastDue ? "Your Pro access is paused" : "Unlock the full platform"}
        </h1>
        <p className="mt-3 text-sm text-muted">
          {pastDue
            ? "We couldn't take your last Pro payment, so your access is paused. Update your card to turn everything back on — your account and all your data are exactly where you left them."
            : "Your free plan keeps the Get support button and the Events page. Go Pro to unlock everything else — your morning & night routines, the weekly planner and reviews, the Library, challenges, the community and your Journey."}
        </p>

        {pastDue && (
          <div className="mt-8 border border-brand-accent bg-brand-accent/[0.06] p-5">
            <p className="text-sm font-semibold">There&apos;s a problem with your payment</p>
            <p className="mt-1 text-xs text-muted">
              Update your card and your Pro access comes straight back. It&apos;s usually an expired or blocked card.
            </p>
            <form action={openBillingPortal} className="mt-4">
              <button type="submit" className={PRIMARY}>
                Update your card
              </button>
            </form>
          </div>
        )}

        {!pastDue && !trialUsed && (
          <div className="mt-8 border border-brand-accent bg-brand-accent/[0.06] p-5">
            <p className="text-sm font-semibold">Try Pro free for {TRIAL_DAYS} days</p>
            <p className="mt-1 text-xs text-muted">
              Full access, no card needed. We&apos;ll remind you before it ends — cancel any time.
            </p>
            <form action={startTrial} className="mt-4">
              <button type="submit" className={PRIMARY}>
                Start my {TRIAL_DAYS}-day free trial
              </button>
            </form>
          </div>
        )}

        {/* A past_due member already has a Stripe subscription — a fresh Checkout
            would create a SECOND one, so they only get the "update your card"
            portal route above, never these buy buttons. */}
        {!pastDue && (
          <div className="mt-8 space-y-3">
            <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">
              {trialUsed ? "Go Pro" : "Or go straight to Pro"}
            </h2>
            <div className="flex flex-wrap gap-2">
              <form action={createCheckout}>
                <input type="hidden" name="interval" value="month" />
                <button type="submit" className={PRIMARY}>
                  {gbp(PRO_MONTHLY_PENCE)}/month
                </button>
              </form>
              <form action={createCheckout}>
                <input type="hidden" name="interval" value="year" />
                <button type="submit" className={SECONDARY}>
                  {gbp(PRO_ANNUAL_PENCE)}/year — save 10%
                </button>
              </form>
            </div>
          </div>
        )}

        <div className="mt-10 border-t border-rule-hairline pt-6">
          <p className="text-xs text-muted">On the free plan you can still:</p>
          <div className="mt-3 flex flex-wrap gap-4">
            <span className="self-center text-xs text-muted">
              Use <strong className="text-foreground">Get support</strong> — it&apos;s always in the menu above.
            </span>
            <Link href="/events" className="inline-flex pointer-coarse:min-h-10 items-center text-xs font-extrabold uppercase tracking-wide text-brand-accent-deep">
              View events →
            </Link>
            <Link href="/settings" className="inline-flex pointer-coarse:min-h-10 items-center text-xs font-extrabold uppercase tracking-wide text-brand-accent-deep">
              Manage account →
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
