import Image from "next/image";
import Link from "next/link";
import { formatGbp } from "@/lib/billing/plans";
import { COACHING, COACHING_MONTHLY_PENCE } from "@/components/marketing/pricing/data";
import { CoachingIconSvg } from "@/components/marketing/pricing/CoachingIcon";

// The intro is real copy from neverthrowinthetowel.com's One-to-One Coaching
// page (two typos lightly cleaned up; "thousands of men" made gender-neutral as
// "thousands of people", like the rest of the coaching copy). The
// offer itself -- badge, tagline, what you get, price, apply CTA -- comes from
// COACHING in pricing/data.ts, the same source as the /pricing coaching card,
// so the two pages always describe the same service at the same price.

export default function CoachingPage() {
  return (
    <main>
      <section className="bg-brand-background px-6 py-16 text-center text-brand-foreground">
        <span className="inline-block bg-brand-accent px-3 py-1 text-[11px] font-extrabold uppercase tracking-[0.16em] text-brand-accent-foreground">
          {COACHING.badge}
        </span>
        <h1 className="mt-5 text-3xl font-extrabold sm:text-4xl">{COACHING.title}</h1>
        <p className="mt-3 text-lg tracking-wide text-brand-foreground/90">&quot;You make the change&quot;</p>
        <p className="mx-auto mt-4 max-w-2xl text-base font-semibold leading-relaxed text-brand-foreground/80">
          {COACHING.tagline}
        </p>
      </section>

      <section className="bg-background px-6 py-16 text-foreground">
        <div className="mx-auto grid max-w-4xl grid-cols-1 items-center gap-10 md:grid-cols-2">
          <div className="space-y-4 text-sm leading-relaxed text-foreground/80">
            <p>
              Anthony has worked with thousands of people specifically in a 1-to-1 setting — from his work with the
              Never Throw in the Towel Project and his work in the hair industry, 1-to-1 in the barber&apos;s chair.
            </p>
            <p>
              The strapline of the Thrive Project is &quot;you make the change.&quot; Anthony is passionate about
              this being the strapline as he believes the change has come from YOU. Some people get lost or just
              need that nudge, that accountability, and that support to help make those changes and improvements.
              It&apos;s NEVER too late to make those changes and improvements, and that&apos;s why Anthony created
              the 1-to-1 coaching platform.
            </p>
            <p>
              There&apos;s no silver bullet or one-size-fits-all, so this will always be tailored to individuals. But
              getting the key fundamentals consistently will always be in play in the 1-to-1 coaching platform.
            </p>
            <p>
              The aim of the 1-2-1 is to get you to a point where you don&apos;t actually need the coaching anymore —
              you&apos;ve learnt the mindset and tools to carry on by yourself.
            </p>
            <p>
              Once you&apos;ve found that being part of the community is something you enjoy and get value from, the
              community group is still there for you to be involved in.
            </p>
          </div>
          <div className="overflow-hidden">
            <Image
              src="/site/founder-speaking.jpg"
              alt="Anthony Hutton"
              width={1200}
              height={1486}
              sizes="(min-width: 768px) 428px, 100vw"
              className="h-full w-full object-cover object-top"
            />
          </div>
        </div>
      </section>

      <section className="bg-background px-6 pb-16 text-foreground">
        <div className="mx-auto grid max-w-4xl grid-cols-1 items-center gap-10 md:grid-cols-2">
          <div className="overflow-hidden">
            <Image
              src="/site/community-group.jpg"
              alt="Never Throw In The Towel community"
              width={1200}
              height={690}
              sizes="(min-width: 768px) 428px, 100vw"
              className="h-full w-full object-cover"
            />
          </div>
          <div>
            <h2 className="text-xl font-bold">What you get</h2>
            <p className="mt-3 text-sm leading-relaxed text-foreground/80">{COACHING.blurb}</p>
            <ul className="mt-6 space-y-5">
              {COACHING.includes.map((item) => (
                <li key={item.title} className="flex gap-4">
                  <span
                    className="flex h-11 w-11 shrink-0 items-center justify-center bg-brand-accent/10 text-brand-accent-deep"
                    aria-hidden
                  >
                    <CoachingIconSvg icon={item.icon} />
                  </span>
                  <div>
                    <p className="font-extrabold leading-snug tracking-tight">{item.title}</p>
                    <p className="mt-1 text-sm leading-relaxed text-foreground/80">{item.blurb}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="bg-brand-background px-6 py-16 text-center text-brand-foreground">
        <h2 className="mx-auto max-w-2xl text-3xl font-bold">{COACHING.closingHeadline}</h2>
        <p className="mx-auto mt-3 max-w-xl text-sm text-brand-foreground/70">{COACHING.closingNote}</p>
        {/* Same constant as the /pricing coaching card, so the two never disagree. */}
        <p className="mt-6 flex items-baseline justify-center gap-1.5">
          <span className="text-4xl font-extrabold tracking-tight">{formatGbp(COACHING_MONTHLY_PENCE)}</span>
          <span className="text-sm font-semibold text-brand-foreground/70">/ month</span>
        </p>
        <p className="mt-1 text-sm text-brand-foreground/70">{COACHING.priceNote}</p>
        <a
          href={COACHING.applyHref}
          className="mt-6 inline-flex min-h-[52px] w-full items-center justify-center bg-brand-accent px-6 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-colors hover:bg-brand-accent-deep sm:w-auto"
        >
          {COACHING.applyCta} →
        </a>
      </section>

      <section className="bg-background px-6 py-16 text-center">
        <Link href="/#testimonials" className="inline-flex pointer-coarse:min-h-11 items-center text-sm font-medium text-brand-accent underline">
          Read what people are saying
        </Link>
      </section>
    </main>
  );
}
