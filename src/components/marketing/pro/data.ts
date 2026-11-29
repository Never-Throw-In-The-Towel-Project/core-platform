// Content for the B2C Pro sales landing page (/pro).
//
// Headline/body copy is NTITT's own drafted wording, used verbatim. Everything
// else describes REAL product behaviour -- the Pro feature list mirrors the
// /upgrade paywall copy, the free-plan allowlist and the trial/cancel answers
// mirror docs/SUBSCRIPTIONS_PLAN.md and the entitlement resolver -- so nothing
// here promises something the platform doesn't do. Prices are NOT written here:
// they're read from src/lib/billing/plans.ts so the page can never drift from
// what Stripe actually charges.

import { TRIAL_DAYS } from "@/lib/billing/plans";

/**
 * The hero film -- "the why in why we do what we do". The ID is from the link
 * NTITT supplied (youtube.com/watch?v=9VeBBTdgx9k); swap it here to change the
 * film. `title` is the player's accessible name; `caption` sits beneath it.
 */
export const HERO_VIDEO = {
  youtubeId: "9VeBBTdgx9k",
  title: "Why Never Throw In The Towel exists",
  caption: "Why we do what we do",
} as const;

/**
 * The two feature showcases ("Your Personal Growth. In Your Pocket.").
 * `image` is the only thing to change when the dedicated Win the Morning /
 * Confidence video photographs are supplied: drop them in public/site/ and
 * point these paths at them (portrait, ~4:5 or taller, crops centre).
 */
export const SHOWCASES = [
  {
    title: "Win Your Day",
    blurb: "Daily structure, reflection and healthier habits.",
    image: "/site/hero-boxing.jpg",
    alt: "Anth Hutton in the boxing ring",
    objectPosition: "50% 20%",
  },
  {
    title: "Train Your Mind",
    blurb: "On-demand mindset, confidence and personal development training.",
    image: "/site/founder-speaking.jpg",
    alt: "Anth Hutton delivering a talk",
    objectPosition: "50% 15%",
  },
] as const;

/** Everything Pro unlocks -- the real gated surfaces (see the /upgrade page). */
export const PRO_FEATURES = [
  "Morning & night routines — your daily guided journal",
  "The weekly planner, plus 30, 60 & 90-day reviews",
  "The full on-demand video Library",
  "Guided challenges and step challenges",
  "The NTITT community and Wins Board",
  "Your private Journey — streaks, badges and progress",
] as const;

/** What the free plan always keeps (the Freemium allowlist). */
export const FREE_FEATURES = ["Get Support — always free, never behind a paywall", "The Events page"] as const;

export type Faq = { q: string; a: string };

export const FAQS: Faq[] = [
  {
    q: "Do I need a card to start?",
    a: `No. Your ${TRIAL_DAYS}-day free trial gives you full Pro access with no card needed. We'll remind you before it ends.`,
  },
  {
    q: "What happens when my trial ends?",
    a: "Choose monthly or annual to keep Pro. If you don't, you simply move to the free plan — your account and everything you've written are kept, exactly as you left them.",
  },
  {
    q: "Can I cancel any time?",
    a: "Yes. Cancel whenever you like from Settings → Billing. You keep Pro until the end of the period you've already paid for.",
  },
  {
    q: "Who can see my journal?",
    a: "Only you. Your check-ins, ratings and Journey are private to you — never visible to an employer, and never visible to NTITT.",
  },
  {
    q: "What if I need help right now?",
    a: "Get Support is on every page and is always free — it's never part of what you pay for.",
  },
];
