import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

const { dispatchSupportAlert, escalateOnDeliveryFailureIfNeeded } = await import("./alert");

// Finding M4: an alert routed to the NTITT fallback (company hourly cap reached)
// must actually go to the fallback, must never go NOWHERE (unset fallback ->
// company contact), and a failed fallback falls back to the company contact.
const COMPANY = {
  name: "Acme",
  support_contact_name: "Pat",
  support_contact_phone: "+1222333444",
  support_contact_email: "pat@acme.co",
};
const INPUT = { requestId: "req-1", company: COMPANY, contactDisplayName: null, urgency: "urgent" as const, contactMethod: null };

type Sent = { channel: "sms" | "email"; to: string; body: string; subject?: string };

let fetchMock: ReturnType<typeof vi.fn>;
let sent: Sent[];
let failTo: Set<string>;

beforeEach(() => {
  vi.stubEnv("TWILIO_ACCOUNT_SID", "ACxxxxxxxx");
  vi.stubEnv("TWILIO_AUTH_TOKEN", "token");
  vi.stubEnv("TWILIO_FROM_NUMBER", "+10000000000");
  vi.stubEnv("BREVO_API_KEY", "brevo-key");
  vi.stubEnv("BREVO_SENDER_EMAIL", "no-reply@example.com");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.com");
  vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "ack-secret");
  vi.stubEnv("NTITT_FALLBACK_CONTACT_PHONE", "+44999");
  vi.stubEnv("NTITT_FALLBACK_CONTACT_EMAIL", "fallback@ntitt.test");
  sent = [];
  failTo = new Set();

  fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    let to: string;
    if (String(url).includes("api.twilio.com")) {
      const p = new URLSearchParams(String(init.body));
      to = p.get("To")!;
      sent.push({ channel: "sms", to, body: p.get("Body")! });
    } else {
      const b = JSON.parse(String(init.body));
      to = b.to[0].email;
      sent.push({ channel: "email", to, body: b.textContent, subject: b.subject });
    }
    const ok = !failTo.has(to);
    return { ok, status: ok ? 200 : 500, json: async () => ({ sid: "SM1", messageId: "BRV1", message: "fail" }) };
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("dispatchSupportAlert routing (M4)", () => {
  it("company route goes to the company contact only", async () => {
    const status = await dispatchSupportAlert(INPUT, { route: "company" });
    expect(new Set(sent.map((s) => s.to))).toEqual(new Set(["+1222333444", "pat@acme.co"]));
    expect(status.route).toBe("company");
  });

  it("fallback route goes to the NTITT fallback, not the company contact, and says why", async () => {
    const status = await dispatchSupportAlert(INPUT, { route: "fallback" });
    expect(new Set(sent.map((s) => s.to))).toEqual(new Set(["+44999", "fallback@ntitt.test"]));
    expect(sent.find((s) => s.channel === "sms")!.body).toMatch(/ROUTED TO NTITT -- Acme/);
    expect(status.route).toBe("fallback");
    expect(status.escalation).toBeUndefined();
  });

  it("fallback route with NO fallback configured still alerts the company contact", async () => {
    vi.stubEnv("NTITT_FALLBACK_CONTACT_PHONE", "");
    vi.stubEnv("NTITT_FALLBACK_CONTACT_EMAIL", "");
    const status = await dispatchSupportAlert(INPUT, { route: "fallback" });
    expect(new Set(sent.map((s) => s.to))).toEqual(new Set(["+1222333444", "pat@acme.co"]));
    expect(status.route).toBe("company");
  });

  it("a fallback-routed alert that fails on every channel escalates to the company contact", async () => {
    failTo = new Set(["+44999", "fallback@ntitt.test"]);
    const status = await dispatchSupportAlert(INPUT, { route: "fallback" });
    expect(status.escalation?.reason).toBe("dispatch_failed");
    expect(sent.slice(2).map((s) => s.to).sort()).toEqual(["+1222333444", "pat@acme.co"]);
  });

  it("an urgency-raised update is labelled as an update to the same request", async () => {
    await dispatchSupportAlert(INPUT, { route: "company", kind: "urgency_raised" });
    expect(sent.find((s) => s.channel === "sms")!.body).toMatch(/^UPDATE -- the person who asked for support/);
    expect(sent.find((s) => s.channel === "email")!.subject).toMatch(/^UPDATE — Ask for Support/);
  });

  it("a delivery failure on a fallback-routed alert escalates to the company contact", async () => {
    const result = await escalateOnDeliveryFailureIfNeeded(INPUT, false, "fallback");
    expect(result?.reason).toBe("delivery_failed");
    expect(sent.map((s) => s.to).sort()).toEqual(["+1222333444", "pat@acme.co"]);
  });
});
