import type { Faq } from "@/components/marketing/pro/data";

/**
 * A no-JS FAQ accordion (native <details>), shared by the /pro and /pricing
 * pages. Hairline-ruled rows; the accent "+" rotates to an "×" when open.
 */
export function FaqList({ faqs }: { faqs: readonly Faq[] }) {
  return (
    <div className="mt-8 border-t border-rule-border">
      {faqs.map((faq) => (
        <details key={faq.q} className="group border-b border-rule-border">
          <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-4 py-4 text-base font-extrabold tracking-tight [&::-webkit-details-marker]:hidden">
            {faq.q}
            <span
              aria-hidden
              className="text-2xl font-semibold leading-none text-brand-accent-deep transition-transform group-open:rotate-45"
            >
              +
            </span>
          </summary>
          <p className="pb-5 pr-8 text-[15px] leading-relaxed text-muted">{faq.a}</p>
        </details>
      ))}
    </div>
  );
}
