import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/dal", () => ({ verifySession: async () => ({ userId: "user-1" }) }));

const upsert = vi.fn(async () => ({ error: null }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({ from: () => ({ upsert }) }),
}));

const { subscribeToPush } = await import("./pushSubscription");

const keys = { p256dh: "B" + "A".repeat(86), auth: "A".repeat(22) };

beforeEach(() => vi.clearAllMocks());

describe("subscribeToPush (L4)", () => {
  it("stores a real push-service subscription", async () => {
    const res = await subscribeToPush({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys });
    expect(res).toEqual({ ok: true });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://169.254.169.254/latest/meta-data/",
    "https://internal.service.local/hook",
  ])("refuses %s without touching the database", async (endpoint) => {
    const res = await subscribeToPush({ endpoint, keys });
    expect(res).toEqual({ ok: false });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("refuses malformed keys", async () => {
    const res = await subscribeToPush({
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      keys: { p256dh: "x".repeat(5000), auth: "y" },
    });
    expect(res).toEqual({ ok: false });
    expect(upsert).not.toHaveBeenCalled();
  });
});
