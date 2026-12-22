import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NEUTRAL_RESPONSE_MS } from "@/lib/auth/neutralSend";

// The sign-in link and reset forms must not reveal whether an email has an
// account: same answer, same time, whatever Supabase says about it.
vi.mock("server-only", () => ({}));
const after = vi.fn();
vi.mock("next/server", () => ({ after: (p: unknown) => after(p) }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/dal", () => ({ verifySession: vi.fn() }));
vi.mock("@/lib/auth/landing", () => ({ resolveLandingPath: vi.fn() }));
vi.mock("@/lib/security/authRateLimit", () => ({ allowAuthAttempt: async () => true }));

const auth = { signInWithOtp: vi.fn(), resetPasswordForEmail: vi.fn() };
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth }) }));

const { signInWithMagicLink, requestPasswordReset } = await import("./auth");

type Reply = { error: { code?: string; status?: number } | null };
const replyAfter = (ms: number, reply: Reply) => () =>
  new Promise<Reply>((resolve) => setTimeout(() => resolve(reply), ms));

function form(): FormData {
  const fd = new FormData();
  fd.set("email", "someone@example.com");
  return fd;
}

/** The answer, and how long it took on the fake clock. */
async function timed(action: () => Promise<unknown>) {
  const start = Date.now();
  const done = action().then((state) => ({ state, ms: Date.now() - start }));
  await vi.advanceTimersByTimeAsync(20_000);
  return done;
}

const errorLog = vi.spyOn(console, "error");

beforeEach(() => {
  vi.clearAllMocks();
  errorLog.mockImplementation(() => {});
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://neverthrowinthetowel.uk");
});
afterEach(() => void vi.useRealTimers());

describe.each([
  ["sign-in link", () => signInWithMagicLink({ status: "idle" }, form()), auth.signInWithOtp],
  ["password reset", () => requestPasswordReset({ status: "idle" }, form()), auth.resetPasswordForEmail],
])("%s", (_name, submit, supabase) => {
  it.each<[string, number, Reply]>([
    ["a member, email sent", 700, { error: null }],
    ["no account", 20, { error: { code: "otp_disabled", status: 422 } }],
    ["a member asking again within a minute", 40, { error: { code: "over_email_send_rate_limit", status: 429 } }],
    ["a member whose email failed to send", 900, { error: { status: 500 } }],
    ["a member, slow to send", 6000, { error: null }],
    ["a member, slow and then failing", 6000, { error: { status: 504 } }],
  ])("%s: same answer at the same moment", async (_case, ms, reply) => {
    supabase.mockImplementation(replyAfter(ms, reply));
    expect(await timed(submit)).toEqual({ state: { status: "sent" }, ms: NEUTRAL_RESPONSE_MS });
  });

  it("lets a slow send finish in the background", async () => {
    supabase.mockImplementation(replyAfter(6000, { error: null }));
    await timed(submit);
    expect(after).toHaveBeenCalledTimes(1);
    await expect(after.mock.calls[0][0]).resolves.toBe("sent");
  });

  it("logs a hidden failure without the email, and doesn't log a stranger's attempt", async () => {
    supabase.mockImplementation(replyAfter(50, { error: { status: 500 } }));
    await timed(submit);
    expect(String(errorLog.mock.calls[0][0])).toContain("auth_email_not_sent");
    expect(JSON.stringify(errorLog.mock.calls)).not.toContain("someone@");

    errorLog.mockClear();
    supabase.mockImplementation(replyAfter(50, { error: { code: "otp_disabled", status: 422 } }));
    await timed(submit);
    expect(errorLog).not.toHaveBeenCalled();
  });
});

describe("sign-in link: problems that say nothing about the account are still shown", () => {
  it.each<[string, () => Promise<Reply>]>([
    ["Supabase unreachable", replyAfter(10, { error: { status: 0 } })],
    ["Supabase's per-IP limit", replyAfter(10, { error: { code: "over_request_rate_limit", status: 429 } })],
    ["a thrown error", () => Promise.reject(new Error("bad config"))],
  ])("%s", async (_case, reply) => {
    auth.signInWithOtp.mockImplementation(reply);
    const { state } = await timed(() => signInWithMagicLink({ status: "idle" }, form()));
    expect(state).toMatchObject({ status: "error" });
  });
});
