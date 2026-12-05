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

import { formatGbp } from "@/lib/billing/plans";
import { CONTACT_MAILTO } from "@/components/marketing/home/data";
import { FAQS as PRO_FAQS, type Faq } from "@/components/marketing/pro/data";

/** The workplace-licence enquiry, pre-subjected so it lands in the right pile. */
export const WORKPLACE_QUOTE_MAILTO = `${CONTACT_MAILTO}?subject=${encodeURIComponent("Workplace licence quote")}`;

/** The in-person booking enquiry (barbershop / keynote). */
export const BOOKING_MAILTO = `${CONTACT_MAILTO}?subject=${encodeURIComponent("Booking enquiry")}`;

/** A one-to-one coaching application -- coaching is application-only. */
export const COACHING_APPLY_MAILTO = `${CONTACT_MAILTO}?subject=${encodeURIComponent("One-to-one coaching application")}`;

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

/** In-person bookings, each tailored to the booking -- quoted individually. */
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
];

/**
 * One-to-one coaching: the one in-person service with a published price. Paid
 * directly to Anthony, not through Stripe, so the figure lives here rather than
 * in lib/billing/plans.ts. Shared by /pricing and /what-i-do/coaching so the two
 * can never show different prices.
 */
export const COACHING_MONTHLY_PENCE = 24700; // £247.00

export type CoachingIcon = "calendar" | "chat" | "target" | "laptop";
export type CoachingInclude = { icon: CoachingIcon; title: string; blurb: string };

/**
 * The coaching offer's copy. Written for everyone (no gendered language about
 * the client -- data.test.ts guards this). "Full community membership" is left
 * out on purpose: the community is a Pro feature and there is no way yet to
 * grant an individual Pro without a Stripe subscription.
 */
export const COACHING = {
  title: "One-to-One Coaching",
  badge: "Limited spaces · Application only",
  tagline: "Take back control. Raise your standards. Become the person you know you're capable of being.",
  blurb:
    "For anyone tired of going round in circles and ready to make lasting change. Personal coaching, clear direction and someone in your corner who'll hold you accountable.",
  includes: [
    {
      icon: "calendar",
      title: "Two private coaching sessions every month",
      blurb: "Focused entirely on you, your challenges and your progress.",
    },
    {
      icon: "chat",
      title: "Unlimited WhatsApp access to Anthony",
      blurb: "Support and accountability between sessions.",
    },
    {
      icon: "target",
      title: "Your personalised roadmap to success",
      blurb: "Built around your goals, your challenges and the person you want to become.",
    },
    {
      icon: "laptop",
      title: "Flexible coaching sessions",
      blurb: "Online or in person, arranged directly with Anthony.",
    },
  ] satisfies CoachingInclude[],
  priceNote: "VAT exempt. No minimum term.",
  closingHeadline: "Stop putting off the changes you know you need to make.",
  closingNote: "Spaces are limited so everyone gets the personal attention they deserve.",
  applyCta: "Apply to work with Anthony",
  applyHref: COACHING_APPLY_MAILTO,
  learnMoreHref: "/what-i-do/coaching",
} as const;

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
  {
    q: "How much is one-to-one coaching?",
    a: `${formatGbp(COACHING_MONTHLY_PENCE)} a month (VAT exempt, with no minimum term), for two private sessions every month and WhatsApp access to Anthony between them. Spaces are limited and coaching is by application — get in touch to apply.`,
  },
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
