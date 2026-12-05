import { describe, expect, it } from "vitest";
import { formatGbp } from "@/lib/billing/plans";
import { COACHING, COACHING_APPLY_MAILTO, COACHING_MONTHLY_PENCE, IN_PERSON_SERVICES, PRICING_FAQS } from "./data";

describe("one-to-one coaching pricing", () => {
  it("is £247.00 a month", () => {
    expect(COACHING_MONTHLY_PENCE).toBe(24700);
    expect(formatGbp(COACHING_MONTHLY_PENCE)).toBe("£247.00");
  });

  it("states it is VAT exempt with no minimum term", () => {
    expect(COACHING.priceNote).toBe("VAT exempt. No minimum term.");
    const faq = PRICING_FAQS.find((f) => f.q === "How much is one-to-one coaching?");
    expect(faq?.a).toMatch(/VAT exempt, with no minimum term/);
  });

  it("is no longer listed as priced on enquiry", () => {
    expect(IN_PERSON_SERVICES.map((s) => s.title)).not.toContain(COACHING.title);
  });

  it("applies by a pre-subjected email", () => {
    expect(COACHING.applyHref).toBe(COACHING_APPLY_MAILTO);
    expect(COACHING_APPLY_MAILTO).toMatch(/^mailto:.+\?subject=One-to-one%20coaching%20application$/);
  });

  it("answers the price in the FAQs from the same constant", () => {
    const faq = PRICING_FAQS.find((f) => f.q === "How much is one-to-one coaching?");
    expect(faq?.a).toContain(formatGbp(COACHING_MONTHLY_PENCE));
  });

  it("uses gender-neutral language about the client", () => {
    const copy = [
      COACHING.badge,
      COACHING.tagline,
      COACHING.blurb,
      COACHING.closingHeadline,
      COACHING.closingNote,
      ...COACHING.includes.flatMap((i) => [i.title, i.blurb]),
    ].join(" ");
    expect(copy).not.toMatch(/\b(man|men|man's|men's|he|his|him|himself|guy|guys|brother|brothers|gentlemen)\b/i);
  });
});
