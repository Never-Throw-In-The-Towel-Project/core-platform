import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
type EmailArgs = { to: { email: string; name?: string }[]; html: string; text: string; subject: string };
const sendBrandedEmail = vi.fn<(args: EmailArgs) => Promise<{ ok: boolean }>>(async () => ({ ok: true }));
vi.mock("@/lib/email/brevo", () => ({ sendBrandedEmail: (a: never) => sendBrandedEmail(a) }));

const { sendGuestBookingConfirmEmail } = await import("./guestEmail");

beforeEach(() => vi.clearAllMocks());

describe("sendGuestBookingConfirmEmail (M5)", () => {
  it("never puts submitter-typed text in the email (heading, body or recipient name)", async () => {
    // What a spammer would type into the public form's name field.
    const spamName = "WIN £1000 NOW visit evil.example";
    await sendGuestBookingConfirmEmail({
      toEmail: "victim@example.com",
      eventTitle: "River dip",
      eventWhen: "Sat 5 Sep 2026 · 6:00 pm",
      confirmUrl: "https://app.test/events/confirm?booking=b&token=t",
      cancelUrl: "https://app.test/events/cancel?booking=b&token=t",
      // Not part of the type any more -- a caller passing it must have no effect.
      ...({ guestName: spamName } as object),
    });

    const args = sendBrandedEmail.mock.calls[0][0];
    expect(args.to).toEqual([{ email: "victim@example.com" }]);
    expect(args.html).not.toContain("WIN");
    expect(args.text).not.toContain("WIN");
    expect(args.subject).not.toContain("WIN");
    expect(args.html).toContain("You’re almost booked in");
  });
});
