import Link from "next/link";
import {
  ANNUAL_DISCOUNT_PCT,
  PRO_ANNUAL_PENCE,
  PRO_MONTHLY_PENCE,
  annualPerMonthPence,
  annualSavingPence,
  formatGbp,
} from "@/lib/billing/plans";
import { FREE_FEATURES, PRO_FEATURES } from "@/components/marketing/pro/data";

/**
 * The B2C Pro plan cards (monthly + highlighted annual), the "both plans
 * include" list and the always-free line -- shared by the /pro sales page and
 * the /pricing page so the two can never show different prices or features.
 * Every figure is read from lib/billing/plans.ts (the same constants Checkout
 * uses). Every CTA feeds the existing funnel (/signup -> onboarding -> /upgrade,
 * where the no-card trial and Stripe Checkout live).
 */

const SIGNUP_HREF = "/signup";
// Logged-out visitors are sent through /login and returned here by the proxy.
const UPGRADE_HREF = "/upgrade";

export function Check({ onInk = false }: { onInk?: boolean }) {
  return (
    <svg
      viewBox="0 0 16 16"
      aria-hidden
      className={`mt-[3px] h-4 w-4 shrink-0 ${onInk ? "text-brand-accent-light" : "text-brand-accent-deep"}`}
    >
      <path d="M3 8.5 6.5 12 13 4.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
    </svg>
  );
}

export function ProPlans() {
  return (
    <>
      <div className="mx-auto mt-10 grid max-w-4xl grid-cols-1 gap-6 md:grid-cols-2">
        {/* Monthly (second on phones so the better-value plan leads) */}
        <div className="order-2 flex flex-col border border-rule-border bg-background p-7 sm:p-8 md:order-1">
          <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-muted">Monthly</p>
          <p className="mt-4 flex flex-wrap items-baseline gap-1.5">
            <span className="text-4xl font-extrabold tracking-tight sm:text-5xl">{formatGbp(PRO_MONTHLY_PENCE)}</span>
            <span className="text-sm font-semibold text-muted">/ month</span>
          </p>
          <p className="mt-2 flex-1 text-sm text-muted">Billed monthly. Cancel any time.</p>
          <Link
            href={SIGNUP_HREF}
            className="mt-7 inline-flex min-h-[52px] items-center justify-center border-2 border-foreground px-6 py-3 text-sm font-extrabold uppercase tracking-wide transition-colors hover:bg-foreground hover:text-background"
          >
            Start my free trial
          </Link>
        </div>

        {/* Annual -- the highlighted plan */}
        <div className="relative order-1 flex flex-col border-2 border-brand-accent-vivid bg-brand-background p-7 text-brand-foreground sm:p-8 md:order-2">
          <span className="absolute -top-3 left-7 bg-brand-accent px-3 py-1 text-[11px] font-extrabold uppercase tracking-[0.16em] text-brand-accent-foreground">
            Save {ANNUAL_DISCOUNT_PCT}%
          </span>
          <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-muted-on-ink">Annual · Best value</p>
          {/* Prices step down below sm: "£291.60 / year" at text-5xl is wider than
              this card's ~212px content box on a 320px phone. */}
          <p className="mt-4 flex flex-wrap items-baseline gap-1.5">
            <span className="text-4xl font-extrabold tracking-tight sm:text-5xl">{formatGbp(PRO_ANNUAL_PENCE)}</span>
            <span className="text-sm font-semibold text-muted-on-ink-2">/ year</span>
          </p>
          <p className="mt-2 flex-1 text-sm text-muted-on-ink-2">
            Just {formatGbp(annualPerMonthPence())} a month — you save {formatGbp(annualSavingPence())} a year.
          </p>
          <Link
            href={SIGNUP_HREF}
            className="mt-7 inline-flex min-h-[52px] items-center justify-center bg-brand-accent px-6 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-colors hover:bg-brand-accent-deep"
          >
            Start my free trial
          </Link>
        </div>
      </div>

      <div className="mx-auto mt-6 max-w-4xl border border-rule-border p-7 sm:p-8">
        <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-muted">Both plans include everything</p>
        <ul className="mt-5 grid grid-cols-1 gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
          {PRO_FEATURES.map((f) => (
            <li key={f} className="flex gap-3">
              <Check />
              <span>{f}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="mx-auto mt-8 flex max-w-4xl flex-col gap-4 border-t border-rule-hairline pt-6 text-sm text-muted sm:flex-row sm:items-start sm:justify-between">
        <p>
          <span className="font-semibold text-foreground">Always free:</span> {FREE_FEATURES.join(" · ")}.
        </p>
        <p className="shrink-0">
          Already a member?{" "}
          <Link href={UPGRADE_HREF} className="font-semibold text-brand-accent-deep underline underline-offset-4">
            Sign in to go Pro →
          </Link>
        </p>
      </div>
    </>
  );
}
