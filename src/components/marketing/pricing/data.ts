// Content for the public pricing page (/pricing) and the home-page pricing band.
//
// B2C figures are NOT written here -- they're read from lib/billing/plans.ts so
// the page can never drift from what Stripe charges. B2B has no published rate:
// a workplace licence is a per-employee rate HQ agrees with each company for a
// fixed seat count, billed monthly or annually by invoice or card (see
// docs/SUBSCRIPTIONS_PLAN.md §Phase 2 and lib/billing/companyBilling.ts), so the
// workplace side explains that real model and asks for a quote. Every
// "included" line maps to a shipped feature: company-skinned subdomain (brand
// colour + logo), the company community tab, the HR workspace (People /
// Challenges / Events / Reports), the 90 Day Impact Report and the company's
// own designated support contact.

import { CONTACT_MAILTO } from "@/components/marketing/home/data";
import { FAQS as PRO_FAQS, type Faq } from "@/components/marketing/pro/data";

/** The workplace-licence enquiry, pre-subjected so it lands in the right pile. */
export const WORKPLACE_QUOTE_MAILTO = `${CONTACT_MAILTO}?subject=${encodeURIComponent("Workplace licence quote")}`;

/** The in-person booking enquiry (barbershop / keynote / coaching). */
export const BOOKING_MAILTO = `${CONTACT_MAILTO}?subject=${encodeURIComponent("Booking enquiry")}`;

export type PricingPoint = { title: string; blurb: string };

/** How a workplace licence is priced -- the real B2B billing model. */
export const WORKPLACE_PRICING_POINTS: PricingPoint[] = [
  {
    title: "Priced per employee",
    blurb: "One per-employee rate, agreed with you for the number of seats your team needs.",
  },
  {
    title: "Monthly or annual",
    blurb: "Choose the billing period that fits your budget cycle.",
  },
  {
    title: "Invoice or card",
    blurb: "Pay on invoice terms or by card — whichever suits your finance team.",
  },
  {
    title: "Free for your people",
    blurb: "Everyone on your licence gets full access. They never pay a penny.",
  },
];

/** What a workplace licence includes. */
export const WORKPLACE_INCLUDES = [
  "Every Pro feature, for every employee on your licence",
  "Your own branded space, in your colours and with your logo",
  "A private community just for your team",
  "Company step challenges and your own events",
  "An HR workspace to invite your people and run challenges",
  "The board-ready 90 Day Impact Report",
  "Get Support routed to your own designated support contact",
] as const;

export type InPersonService = { title: string; blurb: string; href: string; cta: string };

/** In-person work, each tailored to the booking -- quoted individually. */
export const IN_PERSON_SERVICES: InPersonService[] = [
  {
    title: "Pop-Up Barbershop",
    blurb: "A keynote followed by free haircuts on-site — a stigma-free way for men to open up.",
    href: "/what-i-do/pop-up-barbershop",
    cta: "Learn more",
  },
  {
    title: "Keynote Speaking",
    blurb: "Anthony shares his lived experience, tailored to your timescale and audience.",
    href: BOOKING_MAILTO,
    cta: "Enquire",
  },
  {
    title: "One-to-One Coaching",
    blurb: "Structured, personal coaching that starts with a day in nature.",
    href: "/what-i-do/coaching",
    cta: "Learn more",
  },
];

function proFaq(q: string): Faq {
  const faq = PRO_FAQS.find((f) => f.q === q);
  if (!faq) throw new Error(`Missing Pro FAQ: ${q}`);
  return faq;
}

/** The pricing page's questions -- both audiences, Pro answers reused verbatim. */
export const PRICING_FAQS: Faq[] = [
  {
    q: "Is there a free plan?",
    a: "Yes. Get Support and the Events page are free for everyone, always. Pro unlocks everything else.",
  },
  proFaq("Do I need a card to start?"),
  proFaq("Can I cancel any time?"),
  {
    q: "My employer has a workplace licence. Do I need Pro?",
    a: "No. If your workplace has an NTITT licence, you'll be invited into your company's own space with full access included. There's nothing for you to pay.",
  },
  {
    q: "How is a workplace licence priced?",
    a: "Per employee, for a fixed number of seats you agree with us, billed monthly or annually by invoice or card. Get in touch and we'll put a quote together for your team.",
  },
  {
    q: "Can my employer see what I write?",
    a: "No. Your check-ins, ratings and Journey are private to you. Workplace reports are built from your company's combined figures only, never an individual's answers or name.",
  },
];
