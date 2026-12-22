import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));
const { verifyTurnstileToken, clientIpFrom, TURNSTILE_SITEVERIFY_URL } = await import("./turnstile");

let fetchMock: ReturnType<typeof vi.fn>;
const respond = (body: unknown, ok = true) =>
  fetchMock.mockResolvedValueOnce({ ok, status: ok ? 200 : 500, json: async () => body });

beforeEach(() => {
  vi.stubEnv("TURNSTILE_SECRET_KEY", "secret-key");
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const opts = { expectedAction: "guest_booking", remoteIp: "203.0.113.7" };

describe("verifyTurnstileToken (M5)", () => {
  it("posts the secret, token and client IP to siteverify and accepts a success", async () => {
    respond({ success: true, action: "guest_booking", hostname: "app.test" });
    expect(await verifyTurnstileToken("tok", opts)).toEqual({ ok: true });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(TURNSTILE_SITEVERIFY_URL);
    const body = new URLSearchParams(String(init.body));
    expect(body.get("secret")).toBe("secret-key");
    expect(body.get("response")).toBe("tok");
    expect(body.get("remoteip")).toBe("203.0.113.7");
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it("fails closed when no secret is configured (never skips the check)", async () => {
    vi.stubEnv("TURNSTILE_SECRET_KEY", "");
    expect(await verifyTurnstileToken("tok", opts)).toEqual({ ok: false, reason: "not_configured" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([[undefined], [null], [""], ["x".repeat(2049)], [42]])("rejects a missing/oversized token %#", async (t) => {
    expect(await verifyTurnstileToken(t, opts)).toEqual({ ok: false, reason: "missing_token" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a failed verification", async () => {
    respond({ success: false, "error-codes": ["timeout-or-duplicate"] });
    expect(await verifyTurnstileToken("tok", opts)).toEqual({ ok: false, reason: "rejected" });
  });

  it("rejects a token minted for a different action", async () => {
    respond({ success: true, action: "login" });
    expect(await verifyTurnstileToken("tok", opts)).toEqual({ ok: false, reason: "action_mismatch" });
  });

  it("fails closed when Cloudflare is unreachable or errors", async () => {
    fetchMock.mockRejectedValueOnce(new Error("network"));
    expect(await verifyTurnstileToken("tok", opts)).toEqual({ ok: false, reason: "unavailable" });
    respond({}, false);
    expect(await verifyTurnstileToken("tok", opts)).toEqual({ ok: false, reason: "unavailable" });
  });
});

describe("clientIpFrom", () => {
  it("takes the first x-forwarded-for hop, then x-real-ip", () => {
    expect(clientIpFrom(new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }))).toBe("203.0.113.7");
    expect(clientIpFrom(new Headers({ "x-real-ip": "198.51.100.2" }))).toBe("198.51.100.2");
    expect(clientIpFrom(new Headers())).toBeNull();
  });
});
