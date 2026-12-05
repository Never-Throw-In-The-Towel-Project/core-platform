import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { PRO_MONTHLY_PENCE, TRIAL_DAYS, formatGbp } from "@/lib/billing/plans";
import { resolveCompanyForHost } from "@/lib/tenant/resolve";
import { PricingLanding } from "@/components/marketing/pricing/PricingLanding";
import { COACHING_MONTHLY_PENCE } from "@/components/marketing/pricing/data";

export const metadata: Metadata = {
  title: "Pricing",
  // Built from the billing catalogue so search snippets never show a stale price.
  description: `NTITT Pro for individuals at ${formatGbp(PRO_MONTHLY_PENCE)} a month, with a ${TRIAL_DAYS}-day free trial and no card needed; a per-employee workplace licence that gives your whole team full access, or one-to-one coaching with Anthony at ${formatGbp(COACHING_MONTHLY_PENCE)} a month.`,
  alternates: { canonical: "/pricing" },
  openGraph: {
    title: "Pricing — Never Throw In The Towel",
    description: "For you, or for your whole workplace. Simple, honest pricing — and Get Support is always free.",
    url: "/pricing",
  },
};

/**
 * Public pricing for both audiences: B2C NTITT Pro and the B2B workplace
 * licence. Like /pro, it only exists on the direct platform -- a partner
 * company's members are already licensed by their employer and can't self-pay
 * (docs/SUBSCRIPTIONS_PLAN.md), so a co-branded host sends visitors to that
 * company's home instead, mirroring the guard on /pro and /signup.
 */
export default async function PricingPage() {
  const company = await resolveCompanyForHost((await headers()).get("host") ?? "");
  if (company) redirect("/");

  return <PricingLanding />;
}
