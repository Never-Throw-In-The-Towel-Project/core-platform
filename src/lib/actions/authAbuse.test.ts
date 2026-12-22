import { beforeEach, describe, expect, it, vi } from "vitest";
import { CAPTCHA_FAILED_MESSAGE } from "@/lib/security/authCaptcha";

// Every public auth form must (1) be rate limited before Supabase is called,
// (2) pass the bot-check token on, and (3) say so when the check fails.
vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "neverthrowinthetowel.uk" }) }));
vi.mock("@/lib/auth/dal", () => ({ verifySession: vi.fn() }));
vi.mock("@/lib/auth/landing", () => ({ resolveLandingPath: async () => "/home" }));
vi.mock("@/lib/tenant/resolve", () => ({ resolveCompanyForHost: async () => null }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const allow = vi.fn();
vi.mock("@/lib/security/authRateLimit", () => ({ allowAuthAttempt: (...a: unknown[]) => allow(...a) }));

const auth = {
  signInWithOtp: vi.fn(),
  signInWithPassword: vi.fn(),
  resetPasswordForEmail: vi.fn(),
  signUp: vi.fn(),
};
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));

const { signInWithMagicLink, signInWithPassword, requestPasswordReset } = await import("./auth");
const { signUp } = await import("./signup");

type AnyAction = (prev: never, fd: FormData) => Promise<{ status: string; message?: string }>;
const forms: [string, AnyAction, ReturnType<typeof vi.fn>, (args: unknown[]) => unknown][] = [
  ["magic_link", signInWithMagicLink as AnyAction, auth.signInWithOtp, (a) => (a[0] as { options: { captchaToken?: string } }).options.captchaToken],
  ["password_login", signInWithPassword as AnyAction, auth.signInWithPassword, (a) => (a[0] as { options: { captchaToken?: string } }).options.captchaToken],
  ["password_reset", requestPasswordReset as AnyAction, auth.resetPasswordForEmail, (a) => (a[1] as { captchaToken?: string }).captchaToken],
  ["signup", signUp as AnyAction, auth.signUp, (a) => (a[0] as { options: { captchaToken?: string } }).options.captchaToken],
];

function form(token?: string): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries({
    email: "member@example.com",
    password: "password123",
    confirmPassword: "password123",
    fullName: "A Member",
    dateOfBirth: "1990-05-01",
    identityPreference: "anonymous",
    phone: "07400 123456",
    consent: "yes",
  })) fd.set(k, v);
  if (token !== undefined) fd.set("captchaToken", token);
  return fd;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://neverthrowinthetowel.uk");
  allow.mockResolvedValue(true);
  for (const fn of Object.values(auth)) {
    fn.mockResolvedValue({ data: {}, error: { code: "captcha_failed", message: "captcha protection: request disallowed" } });
  }
});

describe.each(forms)("%s", (name, action, supabaseCall, tokenOf) => {
  const submit = (fd: FormData) => action({ status: "idle" } as never, fd);

  it("stops before Supabase when over the limit", async () => {
    allow.mockResolvedValue(false);
    const res = await submit(form("tok"));
    expect(allow).toHaveBeenCalledWith(name, "member@example.com");
    expect(res.status).toBe("error");
    expect(supabaseCall).not.toHaveBeenCalled();
  });

  it("passes the bot-check token to Supabase", async () => {
    await submit(form("tok-123"));
    expect(tokenOf(supabaseCall.mock.calls[0])).toBe("tok-123");
  });

  it("still submits with no token, or an absurd one, and leaves the decision to Supabase", async () => {
    await submit(form());
    await submit(form("x".repeat(2049)));
    expect(tokenOf(supabaseCall.mock.calls[0])).toBeUndefined();
    expect(tokenOf(supabaseCall.mock.calls[1])).toBeUndefined();
  });

  it("explains a failed bot check instead of a generic or false message", async () => {
    expect(await submit(form("bad"))).toEqual({ status: "error", message: CAPTCHA_FAILED_MESSAGE });
  });
});
