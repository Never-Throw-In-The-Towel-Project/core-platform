import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

let requestHeaders = new Headers();
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));

type RpcArgs = { p_keys: string[]; p_limits: number[]; p_window_seconds: number[] };
const abortSignal = vi.fn();
const rpc = vi.fn<(name: string, args: RpcArgs) => { abortSignal: typeof abortSignal }>(() => ({ abortSignal }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

const { allowAuthAttempt, rateLimitIpKey, AUTH_RATE_LIMITS } = await import("./authRateLimit");

const argsOf = (call: number) => rpc.mock.calls[call][1];

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-secret");
  requestHeaders = new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" });
  abortSignal.mockResolvedValue({ data: true, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("allowAuthAttempt", () => {
  it("checks the address first, then the pair, then the email, with the configured limits", async () => {
    expect(await allowAuthAttempt("password_login", "a@example.com")).toBe(true);
    const [name] = rpc.mock.calls[0];
    expect(name).toBe("hit_auth_rate_limits");
    expect(argsOf(0).p_keys.map((k) => k.split(":")[1])).toEqual(["ip", "email_ip", "email"]);
    const { ip, emailAndIp, email } = AUTH_RATE_LIMITS.password_login;
    expect(argsOf(0).p_limits).toEqual([ip.max, emailAndIp.max, email.max]);
    expect(argsOf(0).p_window_seconds).toEqual([ip, emailAndIp, email].map((l) => l.windowSeconds));
  });

  it("refuses when the database says a limit is exceeded", async () => {
    abortSignal.mockResolvedValue({ data: false, error: null });
    expect(await allowAuthAttempt("magic_link", "a@example.com")).toBe(false);
  });

  it("never sends or logs the raw email or address", async () => {
    abortSignal.mockResolvedValue({ data: false, error: null });
    await allowAuthAttempt("password_login", "secret.person@example.com");
    const seen = JSON.stringify([rpc.mock.calls, vi.mocked(console.warn).mock.calls]);
    expect(seen).not.toContain("secret.person");
    expect(seen).not.toContain("203.0.113.7");
  });

  it("counts one email the same whatever its case or padding, and different emails apart", async () => {
    await allowAuthAttempt("magic_link", "A@Example.com ");
    await allowAuthAttempt("magic_link", "a@example.com");
    await allowAuthAttempt("magic_link", "b@example.com");
    expect(argsOf(0).p_keys).toEqual(argsOf(1).p_keys);
    expect(argsOf(2).p_keys[0]).toBe(argsOf(1).p_keys[0]);
    expect(argsOf(2).p_keys[1]).not.toBe(argsOf(1).p_keys[1]);
  });

  it("keeps the forms' counters separate", async () => {
    await allowAuthAttempt("magic_link", "a@example.com");
    await allowAuthAttempt("password_reset", "a@example.com");
    expect(argsOf(0).p_keys).not.toEqual(argsOf(1).p_keys);
  });

  it("still limits by email when the address is unknown", async () => {
    requestHeaders = new Headers();
    await allowAuthAttempt("password_login", "a@example.com");
    expect(argsOf(0).p_keys.map((k) => k.split(":")[1])).toEqual(["email"]);
  });

  it.each([
    ["a database error", () => abortSignal.mockResolvedValue({ data: null, error: { message: "no such function" } })],
    ["a thrown error or timeout", () => abortSignal.mockRejectedValue(new Error("timeout"))],
    ["a missing key", () => vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "")],
  ])("lets the attempt through and logs it on %s", async (_label, breakIt) => {
    breakIt();
    expect(await allowAuthAttempt("password_login", "a@example.com")).toBe(true);
    expect(String(vi.mocked(console.error).mock.calls[0][0])).toContain("auth_rate_limit_unavailable");
  });
});

describe("rateLimitIpKey", () => {
  it.each([
    ["203.0.113.7", "203.0.113.7"],
    ["::ffff:203.0.113.7", "203.0.113.7"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:db8:1:2::9", "2001:db8:1:2::/64"],
    ["2001:0DB8:0001:0002::9", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["not-an-ip", null],
    [null, null],
  ])("%s -> %s", (input, expected) => {
    expect(rateLimitIpKey(input)).toBe(expected);
  });
});
