import { afterEach, describe, expect, it, vi } from "vitest";
import { createHmac } from "node:crypto";

// alert.ts starts with `import "server-only"` -- see the matching comment
// in aggregates.test.ts for why this needs stubbing before import.
vi.mock("server-only", () => ({}));

// The legacy-token path reads support_requests.created_at with the service-role
// client; each test sets what that lookup returns.
let supportRequestRow: { data: unknown; error: unknown } = { data: null, error: null };
const fromMock = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      fromMock(table);
      const b = {
        select: () => b,
        eq: () => b,
        maybeSingle: () => Promise.resolve(supportRequestRow),
      };
      return b;
    },
  }),
}));

const { checkAckToken, generateAckToken, verifyAckToken, verifyTwilioSignature, ACK_TOKEN_TTL_DAYS } = await import(
  "./alert"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("generateAckToken / verifyAckToken", () => {
  it("returns null when SUPPORT_ACK_TOKEN_SECRET is not configured", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", undefined);
    expect(await generateAckToken("req-1")).toBeNull();
  });

  it("generates a stable, deterministic token for the same request id, secret and time", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    const first = await generateAckToken("req-1", 1_700_000_000_000);
    const second = await generateAckToken("req-1", 1_700_000_000_000);
    expect(first).not.toBeNull();
    expect(first).toBe(second);
  });

  it("generates a different token for a different request id", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    const tokenA = await generateAckToken("req-1");
    const tokenB = await generateAckToken("req-2");
    expect(tokenA).not.toBe(tokenB);
  });

  it("verifies a correctly generated token", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    const token = await generateAckToken("req-1");
    expect(await verifyAckToken("req-1", token!)).toBe(true);
  });

  it("rejects a tampered or unrelated token", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    const token = await generateAckToken("req-1");
    expect(await verifyAckToken("req-1", `${token}extra`)).toBe(false);
    expect(await verifyAckToken("req-1", "")).toBe(false);
    expect(await verifyAckToken("req-1", "not-the-right-token-at-all")).toBe(false);
  });

  it("rejects a token generated for a different request id", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    const tokenForOtherRequest = await generateAckToken("req-2");
    expect(await verifyAckToken("req-1", tokenForOtherRequest!)).toBe(false);
  });

  it("returns false when the secret is unset even if a token is supplied", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", undefined);
    expect(await verifyAckToken("req-1", "anything")).toBe(false);
  });
});

describe("ack token expiry (30 days)", () => {
  const DAY = 86_400_000;
  const T0 = Date.UTC(2026, 11, 1);

  it("is 30 days", () => {
    expect(ACK_TOKEN_TTL_DAYS).toBe(30);
  });

  it("is valid just before 30 days and expired from 30 days on", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    const token = (await generateAckToken("req-1", T0))!;
    expect(await checkAckToken("req-1", token, T0)).toBe("valid");
    expect(await checkAckToken("req-1", token, T0 + 30 * DAY - 1000)).toBe("valid");
    expect(await checkAckToken("req-1", token, T0 + 30 * DAY)).toBe("expired");
    expect(await checkAckToken("req-1", token, T0 + 90 * DAY)).toBe("expired");
    expect(await verifyAckToken("req-1", token, T0 + 31 * DAY)).toBe(false);
  });

  it("can't be extended by editing the expiry in the link (it is covered by the signature)", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    const token = (await generateAckToken("req-1", T0))!;
    const [exp, sig] = token.split(".");
    const pushedOut = `${Number(exp) + 365 * 86_400}.${sig}`;
    expect(await checkAckToken("req-1", pushedOut, T0 + 31 * DAY)).toBe("invalid");
    expect(await checkAckToken("req-1", pushedOut, T0)).toBe("invalid");
  });

  it("reports a forged token as invalid, never as expired", async () => {
    vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
    expect(await checkAckToken("req-1", `1.${"0".repeat(64)}`, T0)).toBe("invalid");
  });

  describe("legacy (pre-expiry) tokens already in inboxes", () => {
    const legacy = (id: string) => createHmac("sha256", "test-secret").update(id).digest("hex");

    it("still work while the request is under 30 days old", async () => {
      vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
      supportRequestRow = { data: { created_at: new Date(T0).toISOString() }, error: null };
      expect(await checkAckToken("req-1", legacy("req-1"), T0 + 29 * DAY)).toBe("valid");
      expect(fromMock).toHaveBeenCalledWith("support_requests");
    });

    it("expire once the request is 30 days old", async () => {
      vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
      supportRequestRow = { data: { created_at: new Date(T0).toISOString() }, error: null };
      expect(await checkAckToken("req-1", legacy("req-1"), T0 + 30 * DAY)).toBe("expired");
    });

    it("fail closed when the request can't be found or the lookup errors", async () => {
      vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
      supportRequestRow = { data: null, error: null };
      expect(await verifyAckToken("req-1", legacy("req-1"), T0)).toBe(false);
      supportRequestRow = { data: null, error: { message: "boom" } };
      expect(await verifyAckToken("req-1", legacy("req-1"), T0)).toBe(false);
    });

    it("are still bound to their own request id (no DB lookup for a bad one)", async () => {
      vi.stubEnv("SUPPORT_ACK_TOKEN_SECRET", "test-secret");
      fromMock.mockClear();
      expect(await checkAckToken("req-1", legacy("req-2"), T0)).toBe("invalid");
      expect(fromMock).not.toHaveBeenCalled();
    });
  });
});

describe("verifyTwilioSignature", () => {
  const url = "https://core-platform-psi.vercel.app/api/webhooks/twilio-status";
  const params: Record<string, string> = { MessageSid: "SM123", MessageStatus: "delivered" };

  it("returns false when there is no signature header", async () => {
    vi.stubEnv("TWILIO_AUTH_TOKEN", "test-token");
    expect(await verifyTwilioSignature(url, params, null)).toBe(false);
  });

  it("returns false when TWILIO_AUTH_TOKEN is not configured", async () => {
    vi.stubEnv("TWILIO_AUTH_TOKEN", undefined);
    expect(await verifyTwilioSignature(url, params, "some-signature")).toBe(false);
  });

  it("accepts a correctly computed signature and rejects a wrong one", async () => {
    vi.stubEnv("TWILIO_AUTH_TOKEN", "test-token");
    const { createHmac } = await import("node:crypto");
    const sortedKeys = Object.keys(params).sort();
    const data = sortedKeys.reduce((acc, key) => acc + key + params[key], url);
    const validSignature = createHmac("sha1", "test-token").update(data, "utf8").digest("base64");

    expect(await verifyTwilioSignature(url, params, validSignature)).toBe(true);
    expect(await verifyTwilioSignature(url, params, "wrong-signature")).toBe(false);
  });
});
