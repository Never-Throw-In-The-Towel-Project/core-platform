import { describe, it, expect } from "vitest";
import { summarizeConfig } from "./config";

// A fully-provisioned env, so individual tests can knock out one var at a time.
const FULL_ENV: Record<string, string> = {
  NEXT_PUBLIC_SUPABASE_URL: "https://x.supabase.co",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon",
  SUPABASE_SERVICE_ROLE_KEY: "service",
  NEXT_PUBLIC_SITE_URL: "https://app.example",
  CRON_SECRET: "cron",
  BREVO_API_KEY: "brevo",
  BREVO_SENDER_EMAIL: "hello@ntitt.co.uk",
  SUPABASE_AUTH_HOOK_SECRET: "v1,whsec_x",
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: "vapub",
  VAPID_PRIVATE_KEY: "vapriv",
  VAPID_SUBJECT: "mailto:ops@ntitt.co.uk",
  SUPPORT_ACK_TOKEN_SECRET: "ack",
  NTITT_FALLBACK_CONTACT_EMAIL: "fallback@ntitt.co.uk",
  TWILIO_ACCOUNT_SID: "sid",
  TWILIO_AUTH_TOKEN: "tok",
  TWILIO_FROM_NUMBER: "+441234567890",
  ANTHROPIC_API_KEY: "sk-ant",
  vimeo_access_token: "vimeo-token",
  STRIPE_SECRET_KEY: "sk_test_x",
  NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY: "pk_test_x",
  STRIPE_WEBHOOK_SECRET: "whsec_x",
  STRIPE_PRICE_PRO_MONTHLY: "price_monthly",
  STRIPE_PRICE_PRO_ANNUAL: "price_annual",
  NEXT_PUBLIC_TURNSTILE_SITE_KEY: "0x4AAAAAAA",
  TURNSTILE_SECRET_KEY: "0x4AAAAAAA-secret",
  GOOGLE_CHAT_ALERT_WEBHOOK_URL: "https://chat.googleapis.com/v1/spaces/x/messages",
};

const group = (summary: ReturnType<typeof summarizeConfig>, key: string) =>
  summary.groups.find((g) => g.key === key)!;

describe("summarizeConfig", () => {
  it("reports criticalOk and every group configured for a full env", () => {
    const summary = summarizeConfig(FULL_ENV);
    expect(summary.criticalOk).toBe(true);
    expect(summary.groups.every((g) => g.configured)).toBe(true);
    expect(summary.groups.flatMap((g) => g.missing)).toEqual([]);
  });

  it("flags a missing critical var by name and fails criticalOk", () => {
    const { CRON_SECRET, ...env } = FULL_ENV;
    void CRON_SECRET;
    const summary = summarizeConfig(env);
    expect(summary.criticalOk).toBe(false);
    const cron = group(summary, "cron");
    expect(cron.configured).toBe(false);
    expect(cron.missing).toEqual(["CRON_SECRET"]);
  });

  it("flags a missing auth-email-hook secret as a critical gap", () => {
    const { SUPABASE_AUTH_HOOK_SECRET, ...env } = FULL_ENV;
    void SUPABASE_AUTH_HOOK_SECRET;
    const summary = summarizeConfig(env);
    expect(summary.criticalOk).toBe(false);
    const hook = group(summary, "authEmailHook");
    expect(hook.configured).toBe(false);
    expect(hook.missing).toEqual(["SUPABASE_AUTH_HOOK_SECRET"]);
  });

  it("treats a blank/whitespace value as unset", () => {
    const summary = summarizeConfig({ ...FULL_ENV, BREVO_API_KEY: "   " });
    expect(group(summary, "email").missing).toEqual(["BREVO_API_KEY"]);
    expect(summary.criticalOk).toBe(false);
  });

  it("lists every missing var in a partially-configured group", () => {
    const summary = summarizeConfig({ ...FULL_ENV, VAPID_PRIVATE_KEY: "", VAPID_SUBJECT: "" });
    expect(group(summary, "push").missing).toEqual(["VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]);
  });

  it("does not fail criticalOk when only a non-critical group is missing", () => {
    const { ANTHROPIC_API_KEY, TWILIO_AUTH_TOKEN, ...env } = FULL_ENV;
    void ANTHROPIC_API_KEY;
    void TWILIO_AUTH_TOKEN;
    const summary = summarizeConfig(env);
    expect(summary.criticalOk).toBe(true);
    expect(group(summary, "ai").configured).toBe(false);
    expect(group(summary, "sms").configured).toBe(false);
  });

  it("treats the (not-yet-live) stripe group as non-critical — its absence keeps criticalOk true", () => {
    const {
      STRIPE_SECRET_KEY,
      NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY,
      STRIPE_WEBHOOK_SECRET,
      STRIPE_PRICE_PRO_MONTHLY,
      STRIPE_PRICE_PRO_ANNUAL,
      ...env
    } = FULL_ENV;
    void STRIPE_SECRET_KEY;
    void NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
    void STRIPE_WEBHOOK_SECRET;
    void STRIPE_PRICE_PRO_MONTHLY;
    void STRIPE_PRICE_PRO_ANNUAL;
    const summary = summarizeConfig(env);
    expect(summary.criticalOk).toBe(true);
    expect(group(summary, "stripe").configured).toBe(false);
  });

  it("never leaks values — only var names appear in `missing`", () => {
    const summary = summarizeConfig({});
    const allMissing = summary.groups.flatMap((g) => g.missing);
    // Every reported name is an env var KEY (SNAKE_CASE — mostly upper, but
    // `vimeo_access_token` is lowercase to match its Vercel var), not a secret
    // value. The point is that a value (with spaces/punctuation) never appears.
    expect(allMissing.every((name) => /^[A-Za-z0-9_]+$/.test(name))).toBe(true);
    expect(summary.criticalOk).toBe(false);
  });

  it("treats the Turnstile keys as critical -- guest booking fails closed without them (M5)", () => {
    const { TURNSTILE_SECRET_KEY: _t, ...env } = FULL_ENV;
    void _t;
    const summary = summarizeConfig(env);
    expect(summary.criticalOk).toBe(false);
    expect(group(summary, "turnstile").missing).toEqual(["TURNSTILE_SECRET_KEY"]);
  });

  it("reports a missing GOOGLE_CHAT_ALERT_WEBHOOK_URL without failing criticalOk", () => {
    const { GOOGLE_CHAT_ALERT_WEBHOOK_URL, ...env } = FULL_ENV;
    void GOOGLE_CHAT_ALERT_WEBHOOK_URL;
    const summary = summarizeConfig(env);
    expect(summary.criticalOk).toBe(true);
    expect(group(summary, "opsAlerts")).toMatchObject({ configured: false, missing: ["GOOGLE_CHAT_ALERT_WEBHOOK_URL"] });
  });
});
