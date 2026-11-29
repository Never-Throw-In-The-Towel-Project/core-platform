import type { Metadata } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { resolveCompanyForHost } from "@/lib/tenant/resolve";
import { ProLanding } from "@/components/marketing/pro/ProLanding";

export const metadata: Metadata = {
  title: "NTITT Pro",
  description:
    "Your daily guided journal, mindset framework and on-demand video library. Try NTITT Pro free for 7 days — no card needed.",
  alternates: { canonical: "/pro" },
  openGraph: {
    title: "NTITT Pro — Change Your Mindset. Change Your Habits. Change Your Life.",
    description: "One app. One daily framework. A better you. Try it free for 7 days — no card needed.",
    url: "/pro",
  },
};

/**
 * The B2C Pro sales landing page. Self-pay only exists for the direct platform
 * (a partner company's members are licensed by their employer -- see
 * docs/SUBSCRIPTIONS_PLAN.md), so on a co-branded partner host this page sends
 * visitors to that company's home instead, mirroring the guard on /signup.
 */
export default async function ProPage() {
  const company = await resolveCompanyForHost((await headers()).get("host") ?? "");
  if (company) redirect("/");

  return <ProLanding />;
}
