import Image from "next/image";
import Link from "next/link";
import { ANNUAL_DISCOUNT_PCT, PRO_MONTHLY_PENCE, TRIAL_DAYS, formatGbp } from "@/lib/billing/plans";
import { Eyebrow } from "@/components/marketing/home/shared";
import { FaqList } from "@/components/marketing/pricing/FaqList";
import { ProPlans } from "@/components/marketing/pricing/ProPlans";
import { FAQS, HERO_VIDEO, SHOWCASES } from "./data";
import { ProVideo } from "./ProVideo";

/**
 * The B2C Pro sales landing page (/pro), in the Modernist system (see
 * globals.css): ink hero + closing band, paper body, zero radius, the NTITT red
 * used by role. Every CTA feeds the existing funnel -- /signup -> onboarding ->
 * the gated app sends a free member to /upgrade, where the no-card trial and
 * Stripe Checkout live -- so this page holds no billing logic of its own.
 * Prices come from lib/billing/plans.ts (the same constants Checkout uses); the
 * plan cards and FAQ accordion are shared with /pricing (components/marketing/pricing).
 */

const SIGNUP_HREF = "/signup";

/** The primary red CTA -- every one feeds the signup -> trial funnel. */
function PrimaryCta({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <Link
      href={SIGNUP_HREF}
      className={`inline-flex min-h-[52px] items-center justify-center bg-brand-accent px-8 py-4 text-center text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-colors hover:bg-brand-accent-deep ${className}`}
    >
      {children}
    </Link>
  );
}

export function ProLanding() {
  return (
    <main className="flex flex-1 flex-col">
      <Hero />
      <Pricing />
      <Showcases />
      <BodyAndMind />
      <Faqs />
      <ClosingCta />
    </main>
  );
}

/* ---- Hero (ink) ------------------------------------------------------------ */
function Hero() {
  return (
    <section className="bg-brand-background px-6 py-16 text-center text-brand-foreground sm:py-24">
      <div className="mx-auto flex max-w-3xl flex-col items-center">
        {/* No hero logo: the sticky nav already carries the mark, and dropping it
            lifts the film into the first screen on a phone. */}
        <p className="text-xs font-extrabold uppercase tracking-[0.22em] text-brand-accent-light-2 sm:text-sm">
          Your journey to a better you starts here
        </p>
        <h1 className="mt-5 text-[38px] font-extrabold leading-[1.05] tracking-tight sm:text-6xl">
          <span className="block">Change Your Mindset.</span>
          <span className="block">Change Your Habits.</span>
          <span className="block text-brand-accent-light">Change Your Life.</span>
        </h1>
      </div>

      {/* The film, front and centre -- the "why" behind everything below. A
          click-to-play facade, so it costs one poster image until pressed. */}
      <figure className="mx-auto mt-10 max-w-4xl sm:mt-12">
        <ProVideo youtubeId={HERO_VIDEO.youtubeId} title={HERO_VIDEO.title} />
        <figcaption className="mt-4 flex items-center justify-center gap-3 text-[11px] font-extrabold uppercase tracking-[0.22em] text-muted-on-ink-2">
          <span className="h-px w-8 bg-brand-accent-vivid" aria-hidden />
          {HERO_VIDEO.caption}
          <span className="h-px w-8 bg-brand-accent-vivid" aria-hidden />
        </figcaption>
      </figure>

      <div className="mx-auto mt-10 flex max-w-3xl flex-col items-center">
        <p className="max-w-xl text-base leading-relaxed text-brand-foreground sm:text-lg">
          Break negative thinking patterns, build healthier habits and take back control of your mental and physical
          wellbeing.
        </p>
        <p className="mt-4 max-w-xl text-[15px] leading-relaxed text-muted-on-ink-2 sm:text-base">
          Your daily guided journal, mindset framework and on-demand video library give you the tools and structure to
          make positive changes, one day at a time.
        </p>
        <PrimaryCta className="mt-9 w-full sm:w-auto">I&apos;m ready to make a change</PrimaryCta>
        <p className="mt-4 text-sm text-muted-on-ink-2">
          Start with a {TRIAL_DAYS}-day free trial — no card needed.
        </p>
        <p className="mt-8 border-t border-ink-hairline pt-6 text-sm font-semibold tracking-wide text-muted-on-ink">
          One app. One daily framework. A better you.
        </p>
      </div>
    </section>
  );
}

/* ---- Your Personal Growth. In Your Pocket. (paper) ------------------------ */
function Showcases() {
  return (
    <section className="border-t border-rule-hairline bg-background px-6 py-16 text-foreground sm:py-24">
      <div className="mx-auto max-w-5xl">
        <h2 className="mx-auto max-w-2xl text-center text-3xl font-extrabold tracking-tight sm:text-4xl">
          Your Personal Growth. In Your Pocket.
        </h2>
        <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 sm:gap-8">
          {SHOWCASES.map((item) => (
            <article key={item.title} className="flex flex-col border border-rule-border bg-background">
              <div className="bg-brand-background p-2">
                <div className="relative aspect-[5/4] w-full overflow-hidden">
                  <Image
                    src={item.image}
                    alt={item.alt}
                    fill
                    sizes="(min-width: 1024px) 30rem, (min-width: 640px) 50vw, 100vw"
                    className="site-photo object-cover"
                    style={{ objectPosition: item.objectPosition }}
                  />
                </div>
              </div>
              <div className="flex flex-1 flex-col p-6 text-center">
                <span className="mx-auto h-[3px] w-10 bg-brand-accent-vivid" aria-hidden />
                <h3 className="mt-4 text-2xl font-extrabold tracking-tight">{item.title}</h3>
                <p className="mt-2 text-[15px] leading-relaxed text-muted">{item.blurb}</p>
              </div>
            </article>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ---- Don't Just Work on Your Body (ink band) ------------------------------ */
function BodyAndMind() {
  return (
    <section className="bg-brand-background px-6 py-16 text-center text-brand-foreground sm:py-20">
      <div className="mx-auto flex max-w-2xl flex-col items-center">
        <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">
          Don&apos;t Just Work on Your Body. <span className="block text-brand-accent-light">Work on Your Mind.</span>
        </h2>
        <p className="mt-4 text-base leading-relaxed text-muted-on-ink-2 sm:text-lg">
          Give yourself the tools to think better, feel better and live better.
        </p>
        <PrimaryCta className="mt-8 w-full sm:w-auto">I&apos;m ready to make a change</PrimaryCta>
      </div>
    </section>
  );
}

/* ---- Pricing (paper) ------------------------------------------------------- */
function Pricing() {
  return (
    <section id="pricing" className="scroll-mt-20 bg-background px-6 py-16 text-foreground sm:py-24">
      <div className="mx-auto max-w-5xl">
        <div className="mx-auto max-w-2xl text-center">
          <div className="flex justify-center">
            <Eyebrow>NTITT Pro</Eyebrow>
          </div>
          <h2 className="mt-4 text-3xl font-extrabold tracking-tight sm:text-4xl">Everything. One simple price.</h2>
          <p className="mt-3 text-[15px] leading-relaxed text-muted sm:text-base">
            Try every Pro feature free for {TRIAL_DAYS} days — no card needed. Then pick the plan that suits you.
          </p>
        </div>
        <ProPlans />
      </div>
    </section>
  );
}

/* ---- FAQs (paper) ---------------------------------------------------------- */
function Faqs() {
  return (
    <section className="border-t border-rule-hairline bg-background px-6 py-16 text-foreground sm:py-20">
      <div className="mx-auto max-w-3xl">
        <Eyebrow>Questions</Eyebrow>
        <h2 className="mt-4 text-3xl font-extrabold tracking-tight">Good to know.</h2>
        <FaqList faqs={FAQS} />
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
        <h2 className="text-3xl font-extrabold tracking-tight sm:text-4xl">Ready to make a change?</h2>
        <p className="mt-3 text-[15px] leading-relaxed text-muted-on-ink-2 sm:text-base">
          {TRIAL_DAYS} days free, then {formatGbp(PRO_MONTHLY_PENCE)} a month — or save {ANNUAL_DISCOUNT_PCT}% when you pay
          annually.
        </p>
        <PrimaryCta className="mt-8 w-full sm:w-auto">I&apos;m ready to make a change</PrimaryCta>
        <p className="mt-6 text-sm font-semibold tracking-wide text-muted-on-ink">
          One app. One daily framework. A better you.
        </p>
      </div>
    </section>
  );
}
