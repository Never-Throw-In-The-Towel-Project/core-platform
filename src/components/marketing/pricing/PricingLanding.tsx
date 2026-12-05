import Image from "next/image";
import Link from "next/link";
import {
  ANNUAL_DISCOUNT_PCT,
  PRO_ANNUAL_PENCE,
  PRO_MONTHLY_PENCE,
  TRIAL_DAYS,
  formatGbp,
} from "@/lib/billing/plans";
import { Eyebrow, PartnerLogoStrip } from "@/components/marketing/home/shared";
import { Check, ProPlans } from "./ProPlans";
import { FaqList } from "./FaqList";
import {
  COACHING,
  COACHING_MONTHLY_PENCE,
  IN_PERSON_SERVICES,
  PRICING_FAQS,
  WORKPLACE_INCLUDES,
  WORKPLACE_PRICING_POINTS,
  WORKPLACE_QUOTE_MAILTO,
  type CoachingIcon,
} from "./data";

/**
 * The public pricing page (/pricing): one place for both audiences, in the
 * Modernist system (see globals.css). An ink hero lets the visitor pick their
 * lane, then: NTITT Pro for individuals (the same plan cards as /pro, priced
 * from lib/billing/plans.ts), the workplace licence (quote-based -- there is no
 * published B2B rate, see ./data.ts), in-person work (one-to-one coaching at a
 * published monthly price, other bookings quoted), and shared FAQs.
 * Holds no billing logic: B2C CTAs feed /signup, B2B CTAs open an enquiry email.
 */
export function PricingLanding() {
  return (
    <main className="flex flex-1 flex-col">
      <Hero />
      <Individuals />
      <Workplaces />
      <InPerson />
      <Faqs />
      <ClosingCta />
    </main>
  );
}

/** A link that's an <a> for mailto/external targets and a <Link> otherwise. */
function SmartLink({ href, className, children }: { href: string; className: string; children: React.ReactNode }) {
  return href.startsWith("/") ? (
    <Link href={href} className={className}>
      {children}
    </Link>
  ) : (
    <a href={href} className={className}>
      {children}
    </a>
  );
}

/* ---- Hero (ink) -- pick your lane ----------------------------------------- */
function Hero() {
  return (
    <section className="bg-brand-background px-6 py-16 text-brand-foreground sm:py-20">
      <div className="mx-auto max-w-5xl">
        <div className="mx-auto max-w-2xl text-center">
          <div className="flex justify-center">
            <Eyebrow onInk>Pricing</Eyebrow>
          </div>
          <h1 className="mt-5 text-[38px] font-extrabold leading-[1.05] tracking-tight sm:text-6xl">
            Simple, honest pricing.
          </h1>
          <p className="mt-5 text-base leading-relaxed text-muted-on-ink-2 sm:text-lg">
            For you, or for your whole workplace. Get Support is always free, for everyone.
          </p>
        </div>

        <div className="mx-auto mt-10 grid max-w-4xl grid-cols-1 gap-5 md:grid-cols-2">
          <a
            href="#individuals"
            className="group flex flex-col border border-ink-hairline p-7 transition-colors hover:border-brand-accent-light sm:p-8"
          >
            <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-brand-accent-light-2">For you</p>
            <p className="mt-2 text-xl font-extrabold tracking-tight">NTITT Pro</p>
            <p className="mt-5 flex items-baseline gap-1.5">
              <span className="text-4xl font-extrabold tracking-tight sm:text-5xl">
                {formatGbp(PRO_MONTHLY_PENCE)}
              </span>
              <span className="text-sm font-semibold text-muted-on-ink-2">/ month</span>
            </p>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-muted-on-ink-2">
              Or {formatGbp(PRO_ANNUAL_PENCE)} a year — save {ANNUAL_DISCOUNT_PCT}%. {TRIAL_DAYS} days free, no card
              needed.
            </p>
            <span className="mt-6 text-sm font-extrabold uppercase tracking-wide text-brand-accent-light group-hover:underline group-hover:underline-offset-4">
              See plans ↓
            </span>
          </a>
          <a
            href="#workplaces"
            className="group flex flex-col border border-ink-hairline p-7 transition-colors hover:border-brand-accent-light sm:p-8"
          >
            <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-brand-accent-light-2">
              For your workplace
            </p>
            <p className="mt-2 text-xl font-extrabold tracking-tight">Workplace licence</p>
            <p className="mt-5 text-4xl font-extrabold tracking-tight sm:text-5xl">Per employee</p>
            <p className="mt-2 flex-1 text-sm leading-relaxed text-muted-on-ink-2">
              Quoted for the size of your team. Full access for your people, at no cost to them.
            </p>
            <span className="mt-6 text-sm font-extrabold uppercase tracking-wide text-brand-accent-light group-hover:underline group-hover:underline-offset-4">
              See how it works ↓
            </span>
          </a>
        </div>
      </div>
    </section>
  );
}

/* ---- For individuals: NTITT Pro (paper) ----------------------------------- */
function Individuals() {
  return (
    <section id="individuals" className="scroll-mt-20 bg-background px-6 py-16 text-foreground sm:py-24">
      <div className="mx-auto max-w-5xl">
        <div className="mx-auto max-w-2xl text-center">
          <div className="flex justify-center">
            <Eyebrow>For individuals</Eyebrow>
          </div>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">
            NTITT Pro. Everything, one simple price.
          </h2>
          <p className="mt-3 text-[15px] leading-relaxed text-muted sm:text-base">
            Try every Pro feature free for {TRIAL_DAYS} days — no card needed. Then pick the plan that suits you.
          </p>
        </div>
        <ProPlans />
        <p className="mx-auto mt-8 max-w-4xl text-center text-sm">
          <Link
            href="/pro"
            className="font-extrabold uppercase tracking-wide text-brand-accent-deep underline-offset-4 hover:underline"
          >
            See everything Pro includes →
          </Link>
        </p>
      </div>
    </section>
  );
}

/* ---- For workplaces: the licence (ink) ------------------------------------ */
function Workplaces() {
  return (
    <section
      id="workplaces"
      className="scroll-mt-20 bg-brand-background px-6 py-16 text-brand-foreground sm:py-24"
    >
      <div className="mx-auto max-w-5xl">
        <div className="max-w-2xl">
          <Eyebrow onInk>For workplaces</Eyebrow>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">
            One licence. Your whole team.
          </h2>
          <p className="mt-3 text-[15px] leading-relaxed text-muted-on-ink-2 sm:text-base">
            Give your people the full platform in your own branded space. You pay the licence; your employees get
            everything, free.
          </p>
        </div>

        <ol className="mt-10 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {WORKPLACE_PRICING_POINTS.map((point, i) => (
            <li key={point.title} className="flex flex-col border border-ink-hairline p-6">
              <span className="text-xs font-extrabold tracking-[0.2em] text-brand-accent-light-2">
                {String(i + 1).padStart(2, "0")}
              </span>
              <p className="mt-3 text-lg font-extrabold tracking-tight">{point.title}</p>
              <p className="mt-2 text-sm leading-relaxed text-muted-on-ink-2">{point.blurb}</p>
            </li>
          ))}
        </ol>

        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-[1.35fr_1fr]">
          <div className="border border-ink-hairline p-7 sm:p-8">
            <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-muted-on-ink">
              Every licence includes
            </p>
            <ul className="mt-5 space-y-3 text-sm">
              {WORKPLACE_INCLUDES.map((item) => (
                <li key={item} className="flex gap-3">
                  <Check onInk />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="flex flex-col border-2 border-brand-accent-vivid p-7 sm:p-8">
            <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-muted-on-ink">Your price</p>
            <p className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">Tailored to your team.</p>
            <p className="mt-3 flex-1 text-sm leading-relaxed text-muted-on-ink-2">
              Tell us roughly how many people you&apos;d like to cover and how you&apos;d prefer to pay, and
              we&apos;ll put a quote together.
            </p>
            <a
              href={WORKPLACE_QUOTE_MAILTO}
              className="mt-7 inline-flex min-h-[52px] items-center justify-center bg-brand-accent px-6 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-colors hover:bg-brand-accent-light-2"
            >
              Get a quote
            </a>
          </div>
        </div>

        <div className="mt-8 flex flex-col gap-3 border-l-2 border-brand-accent-vivid py-1 pl-5">
          <p className="text-[11px] font-extrabold uppercase tracking-[0.22em] text-brand-accent-light-2">
            Private by design
          </p>
          <p className="max-w-2xl text-sm leading-relaxed text-muted-on-ink-2">
            Your reports are built from your company&apos;s combined figures only — never an individual&apos;s
            answers, journal or name.
          </p>
        </div>

        <div className="mt-12">
          <p className="text-[11px] font-extrabold uppercase tracking-[0.2em] text-muted-on-ink">
            Trusted by teams at
          </p>
          <div className="mt-4">
            <PartnerLogoStrip />
          </div>
        </div>
      </div>
    </section>
  );
}

/* ---- In person (paper) ---------------------------------------------------- */
function InPerson() {
  return (
    <section className="bg-background px-6 py-16 text-foreground sm:py-24">
      <div className="mx-auto max-w-5xl">
        <div className="max-w-2xl">
          <Eyebrow>In person</Eyebrow>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">Bring Anthony to you.</h2>
          <p className="mt-3 text-[15px] leading-relaxed text-muted sm:text-base">
            Work with Anthony one-to-one at a set monthly price, or bring him to your workplace or event — tailored
            to you and quoted individually.
          </p>
        </div>
        <CoachingCard />
        <div className="mt-6 grid grid-cols-1 gap-4 md:grid-cols-2">
          {IN_PERSON_SERVICES.map((service) => (
            <div key={service.title} className="flex flex-col border border-rule-border p-6">
              <span className="h-[3px] w-10 bg-brand-accent-vivid" aria-hidden />
              <p className="mt-4 text-lg font-extrabold tracking-tight">{service.title}</p>
              <p className="mt-2 flex-1 text-sm leading-relaxed text-muted">{service.blurb}</p>
              <p className="mt-5 border-t border-rule-hairline pt-4 text-xs font-extrabold uppercase tracking-[0.16em] text-muted">
                Priced on enquiry
              </p>
              <SmartLink
                href={service.href}
                className="mt-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-deep underline-offset-4 hover:underline"
              >
                {service.cta} →
              </SmartLink>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * The featured one-to-one coaching offer -- the flyer's structure (badge, price,
 * "what you get", apply CTA) translated into the Modernist system: square
 * edges, no glow, the same vivid-red frame and edge badge as the annual Pro card.
 */
function CoachingCard() {
  return (
    <div className="relative mt-12 border-2 border-brand-accent-vivid bg-background">
      <span className="absolute -top-3 left-5 bg-brand-accent px-3 py-1 text-[11px] font-extrabold uppercase tracking-[0.16em] text-brand-accent-foreground sm:left-8">
        {COACHING.badge}
      </span>

      <div className="grid grid-cols-1 lg:grid-cols-[1fr_1.1fr]">
        <div className="flex flex-col px-6 pb-8 pt-10 sm:px-10 sm:pb-10">
          <span className="h-[3px] w-10 bg-brand-accent-vivid" aria-hidden />
          <h3 className="mt-4 text-2xl font-extrabold tracking-tight sm:text-3xl">{COACHING.title}</h3>
          <p className="mt-4 text-lg font-extrabold leading-snug tracking-tight">{COACHING.tagline}</p>
          <p className="mt-3 text-sm leading-relaxed text-muted sm:text-[15px]">{COACHING.blurb}</p>

          <p className="mt-8 flex items-baseline gap-1.5">
            <span className="text-5xl font-extrabold tracking-tight">{formatGbp(COACHING_MONTHLY_PENCE)}</span>
            <span className="text-sm font-semibold text-muted">/ month</span>
          </p>
          <p className="mt-2 text-sm text-muted">{COACHING.priceNote}</p>

          <div className="mt-7 flex flex-col gap-4 sm:flex-row sm:items-center sm:gap-6 lg:flex-col lg:items-start lg:gap-5">
            <a
              href={COACHING.applyHref}
              className="inline-flex min-h-[52px] w-full items-center justify-center whitespace-nowrap bg-brand-accent px-6 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-colors hover:bg-brand-accent-deep sm:w-auto"
            >
              {COACHING.applyCta} →
            </a>
            <Link
              href={COACHING.learnMoreHref}
              className="whitespace-nowrap text-center text-sm font-extrabold uppercase tracking-wide text-brand-accent-deep underline-offset-4 hover:underline sm:text-left"
            >
              Learn more →
            </Link>
          </div>
        </div>

        <div className="border-t border-rule-hairline px-6 py-8 sm:px-10 sm:py-10 lg:border-l lg:border-t-0">
          <p className="text-xs font-extrabold uppercase tracking-[0.2em] text-muted">What you get</p>
          <ul className="mt-6 divide-y divide-rule-hairline">
            {COACHING.includes.map((item) => (
              <li key={item.title} className="flex gap-4 py-5 first:pt-0 last:pb-0">
                <span
                  className="flex h-11 w-11 shrink-0 items-center justify-center bg-brand-accent/10 text-brand-accent-deep"
                  aria-hidden
                >
                  <CoachingIconSvg icon={item.icon} />
                </span>
                <div>
                  <p className="font-extrabold leading-snug tracking-tight">{item.title}</p>
                  <p className="mt-1 text-sm leading-relaxed text-muted">{item.blurb}</p>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="border-t border-rule-hairline px-6 py-7 sm:px-10">
        <div className="border-l-2 border-brand-accent-vivid pl-5">
          <p className="text-base font-extrabold tracking-tight sm:text-lg">{COACHING.closingHeadline}</p>
          <p className="mt-1 text-sm leading-relaxed text-muted">{COACHING.closingNote}</p>
        </div>
      </div>
    </div>
  );
}

/** Line icons for the coaching "what you get" list (decorative; square caps to match the Check mark). */
function CoachingIconSvg({ icon }: { icon: CoachingIcon }) {
  const paths: Record<CoachingIcon, React.ReactNode> = {
    // Calendar
    calendar: (
      <>
        <rect x="3.5" y="5" width="17" height="15.5" />
        <path d="M3.5 10h17M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2" />
      </>
    ),
    // Speech bubble (a generic chat mark, not the WhatsApp logo)
    chat: <path d="M4 4.5h16v11.5h-9l-5 4v-4H4z" />,
    // Target
    target: (
      <>
        <circle cx="12" cy="12" r="8.5" />
        <circle cx="12" cy="12" r="4.5" />
        <circle cx="12" cy="12" r="0.75" fill="currentColor" />
      </>
    ),
    // Laptop
    laptop: (
      <>
        <rect x="5" y="5" width="14" height="10" />
        <path d="M2.5 19h19" />
      </>
    ),
  };
  return (
    <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="square">
      {paths[icon]}
    </svg>
  );
}

/* ---- FAQs (paper) --------------------------------------------------------- */
function Faqs() {
  return (
    <section className="border-t border-rule-hairline bg-background px-6 py-16 text-foreground sm:py-20">
      <div className="mx-auto max-w-3xl">
        <Eyebrow>Questions</Eyebrow>
        <h2 className="mt-4 text-3xl font-extrabold tracking-tight">Good to know.</h2>
        <FaqList faqs={PRICING_FAQS} />
      </div>
    </section>
  );
}

/* ---- Closing CTA (ink over photo) ----------------------------------------- */
function ClosingCta() {
  return (
    <section className="relative overflow-hidden bg-brand-background px-6 py-20 text-center text-brand-foreground sm:py-28">
      <Image src="/site/community-large.jpg" alt="" fill sizes="100vw" className="object-cover object-center" />
      <div className="absolute inset-0 bg-brand-background/85" aria-hidden />
      <div className="relative z-10 mx-auto flex max-w-2xl flex-col items-center">
        <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">Ready when you are.</h2>
        <p className="mt-3 text-[15px] leading-relaxed text-muted-on-ink-2 sm:text-base">
          Start your {TRIAL_DAYS}-day free trial today, or talk to us about your workplace.
        </p>
        <div className="mt-8 flex w-full flex-col items-center gap-3 sm:w-auto sm:flex-row sm:justify-center">
          <Link
            href="/signup"
            className="inline-flex min-h-[52px] w-full items-center justify-center bg-brand-accent px-7 py-3.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-colors hover:bg-brand-accent-deep sm:w-auto"
          >
            Start my free trial
          </Link>
          <a
            href={WORKPLACE_QUOTE_MAILTO}
            className="inline-flex min-h-[52px] w-full items-center justify-center border border-muted-on-ink-2 px-7 py-3.5 text-sm font-extrabold uppercase tracking-wide text-brand-foreground transition-colors hover:border-brand-accent-light hover:text-brand-accent-light sm:w-auto"
          >
            Get a workplace quote
          </a>
        </div>
      </div>
    </section>
  );
}
