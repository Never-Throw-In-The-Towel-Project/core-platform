import { describe, it, expect, vi, beforeEach } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));

// Mock the service-role admin client: record upserts, and control the two reads
// per table — billing_customers (customer -> user fallback) and subscriptions
// (the member's CURRENT row, for the stale-subscription guard).
type Res<T> = Promise<{ data: T; error: { message: string } | null }>;
const upsert = vi.fn((): Promise<{ error: { message: string } | null }> => Promise.resolve({ error: null }));
const bcLookup = vi.fn((): Res<{ user_id: string } | null> => Promise.resolve({ data: null, error: null }));
const currentSub = vi.fn(
  (): Res<{ stripe_subscription_id: string | null } | null> => Promise.resolve({ data: null, error: null })
);
const fromMock = vi.fn((table: string) => ({
  upsert,
  select: () => ({ eq: () => ({ maybeSingle: table === "billing_customers" ? bcLookup : currentSub }) }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: fromMock }),
}));

const { mapSubscriptionToRow, resolveUserIdFromObjects, syncSubscriptionFromStripe, isProPrice } = await import(
  "./sync"
);

// A minimal Stripe.Subscription shaped for the fields the mapping reads.
function fakeSub(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: "sub_123",
    status: "active",
    customer: "cus_123",
    cancel_at_period_end: false,
    trial_end: null,
    metadata: {},
    items: { data: [{ current_period_end: 1_800_000_000, price: { id: "price_m" } }] },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  // The two configured Pro prices for this environment.
  vi.stubEnv("STRIPE_PRICE_PRO_MONTHLY", "price_m");
  vi.stubEnv("STRIPE_PRICE_PRO_ANNUAL", "price_y");
  bcLookup.mockResolvedValue({ data: null, error: null });
  currentSub.mockResolvedValue({ data: null, error: null });
  upsert.mockResolvedValue({ error: null });
});

describe("mapSubscriptionToRow", () => {
  it("maps a Stripe subscription to a row, reading current_period_end from the ITEM", () => {
    const row = mapSubscriptionToRow(fakeSub({ cancel_at_period_end: true, trial_end: 1_700_000_000 }), "user-1");
    expect(row).toMatchObject({
      user_id: "user-1",
      source: "stripe",
      status: "active",
      tier: "pro",
      price_id: "price_m",
      stripe_subscription_id: "sub_123",
      cancel_at_period_end: true,
    });
    expect(row.current_period_end).toBe(new Date(1_800_000_000 * 1000).toISOString());
    expect(row.trial_end).toBe(new Date(1_700_000_000 * 1000).toISOString());
  });

  it("tolerates a subscription with no items / no period end", () => {
    const row = mapSubscriptionToRow(fakeSub({ items: { data: [] } }), "user-1");
    expect(row.price_id).toBeNull();
    expect(row.current_period_end).toBeNull();
  });

  it("falls back to the subscription-level current_period_end (older-API webhook payload)", () => {
    // Item has no current_period_end (older API shape puts it on the subscription).
    const sub = fakeSub({ items: { data: [{ price: { id: "price_m" } }] }, current_period_end: 1_900_000_000 });
    const row = mapSubscriptionToRow(sub, "user-1");
    expect(row.current_period_end).toBe(new Date(1_900_000_000 * 1000).toISOString());
  });
});

describe("resolveUserIdFromObjects", () => {
  it("prefers subscription metadata, then session metadata, then client_reference_id", () => {
    expect(resolveUserIdFromObjects(fakeSub({ metadata: { user_id: "u-sub" } }))).toBe("u-sub");
    expect(
      resolveUserIdFromObjects(fakeSub(), { metadata: { user_id: "u-sess" } } as unknown as Stripe.Checkout.Session)
    ).toBe("u-sess");
    expect(
      resolveUserIdFromObjects(fakeSub(), {
        metadata: {},
        client_reference_id: "u-ref",
      } as unknown as Stripe.Checkout.Session)
    ).toBe("u-ref");
    expect(resolveUserIdFromObjects(fakeSub())).toBeNull();
  });
});

describe("isProPrice", () => {
  it("accepts exactly the two configured Pro prices", () => {
    expect(isProPrice("price_m")).toBe(true);
    expect(isProPrice("price_y")).toBe(true);
    expect(isProPrice("price_company_licence")).toBe(false);
    expect(isProPrice(null)).toBe(false);
    expect(isProPrice(undefined)).toBe(false);
  });

  it("accepts nothing when the prices aren't configured (fails closed)", () => {
    vi.stubEnv("STRIPE_PRICE_PRO_MONTHLY", "");
    vi.stubEnv("STRIPE_PRICE_PRO_ANNUAL", "");
    expect(isProPrice("price_m")).toBe(false);
  });
});

describe("syncSubscriptionFromStripe", () => {
  it("upserts billing_customers + subscriptions when the user resolves from metadata", async () => {
    const res = await syncSubscriptionFromStripe(fakeSub({ metadata: { user_id: "user-1" } }));
    expect(res.ok).toBe(true);
    expect(fromMock).toHaveBeenCalledWith("billing_customers");
    expect(fromMock).toHaveBeenCalledWith("subscriptions");
    expect(upsert).toHaveBeenCalledTimes(2);
    // Never looked up the customer mapping — metadata resolved it.
    expect(bcLookup).not.toHaveBeenCalled();
  });

  it("falls back to the billing_customers mapping when metadata is absent", async () => {
    bcLookup.mockResolvedValueOnce({ data: { user_id: "mapped-user" }, error: null });
    const res = await syncSubscriptionFromStripe(fakeSub());
    expect(res.ok).toBe(true);
    expect(bcLookup).toHaveBeenCalled();
    expect(upsert).toHaveBeenCalledTimes(2);
  });

  it("returns ok:false and logs (no upsert) when the user cannot be resolved", async () => {
    const res = await syncSubscriptionFromStripe(fakeSub({ customer: "cus_unknown" }));
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_user");
    expect(console.error).toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("throws (→ 500 → Stripe retry) when the customer lookup FAILS, rather than dropping the event as unmappable", async () => {
    bcLookup.mockResolvedValueOnce({ data: null, error: { message: "db timeout" } });
    await expect(syncSubscriptionFromStripe(fakeSub())).rejects.toThrow(/db timeout/);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("throws (→ webhook 500 → Stripe retry) when the DB upsert fails", async () => {
    upsert.mockResolvedValueOnce({ error: { message: "db down" } });
    await expect(syncSubscriptionFromStripe(fakeSub({ metadata: { user_id: "user-1" } }))).rejects.toThrow(/db down/);
  });

  describe("L2 — only a configured Pro price may grant Pro", () => {
    it("does NOT grant an active subscription on an unknown price (no writes, logged, ACKed)", async () => {
      const sub = fakeSub({
        metadata: { user_id: "user-1" },
        items: { data: [{ current_period_end: 1_800_000_000, price: { id: "price_something_else" } }] },
      });
      const res = await syncSubscriptionFromStripe(sub);
      expect(res).toEqual({ ok: false, reason: "unknown_price" });
      expect(upsert).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalled();
    });

    it("still APPLIES a cancellation on an unknown price (revoking access is always safe)", async () => {
      const sub = fakeSub({
        status: "canceled",
        metadata: { user_id: "user-1" },
        items: { data: [{ current_period_end: 1_800_000_000, price: { id: "price_something_else" } }] },
      });
      const res = await syncSubscriptionFromStripe(sub);
      expect(res.ok).toBe(true);
      expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" }), { onConflict: "user_id" });
    });

    it("grants the annual price too", async () => {
      const sub = fakeSub({
        metadata: { user_id: "user-1" },
        items: { data: [{ current_period_end: 1_800_000_000, price: { id: "price_y" } }] },
      });
      expect((await syncSubscriptionFromStripe(sub)).ok).toBe(true);
    });
  });

  describe("M1 — a dead, superseded subscription never overwrites the member's current one", () => {
    it("ignores a terminal event for a DIFFERENT subscription than the one on file", async () => {
      currentSub.mockResolvedValueOnce({ data: { stripe_subscription_id: "sub_current" }, error: null });
      const old = fakeSub({ id: "sub_old", status: "canceled", metadata: { user_id: "user-1" } });
      const res = await syncSubscriptionFromStripe(old);
      expect(res).toEqual({ ok: true, reason: "stale_subscription" });
      expect(upsert).not.toHaveBeenCalled();
    });

    it("ignores incomplete_expired for a different subscription the same way", async () => {
      currentSub.mockResolvedValueOnce({ data: { stripe_subscription_id: "sub_current" }, error: null });
      const old = fakeSub({ id: "sub_old", status: "incomplete_expired", metadata: { user_id: "user-1" } });
      expect((await syncSubscriptionFromStripe(old)).reason).toBe("stale_subscription");
      expect(upsert).not.toHaveBeenCalled();
    });

    it("APPLIES a live replacement subscription (a genuine new sub supersedes the old)", async () => {
      currentSub.mockResolvedValueOnce({ data: { stripe_subscription_id: "sub_old" }, error: null });
      const replacement = fakeSub({ id: "sub_new", status: "active", metadata: { user_id: "user-1" } });
      const res = await syncSubscriptionFromStripe(replacement);
      expect(res.ok).toBe(true);
      expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ stripe_subscription_id: "sub_new" }), {
        onConflict: "user_id",
      });
    });

    it("APPLIES the cancellation of the subscription that IS on file", async () => {
      currentSub.mockResolvedValueOnce({ data: { stripe_subscription_id: "sub_123" }, error: null });
      const res = await syncSubscriptionFromStripe(fakeSub({ status: "canceled", metadata: { user_id: "user-1" } }));
      expect(res.ok).toBe(true);
      expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ status: "canceled" }), { onConflict: "user_id" });
    });

    it("converts an app-trial row (no subscription id on file) to the paid subscription", async () => {
      currentSub.mockResolvedValueOnce({ data: { stripe_subscription_id: null }, error: null });
      const res = await syncSubscriptionFromStripe(fakeSub({ metadata: { user_id: "user-1" } }));
      expect(res.ok).toBe(true);
      expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ source: "stripe", status: "active" }), {
        onConflict: "user_id",
      });
    });

    it("throws (→ retry) if the current-row read fails, rather than risking an overwrite", async () => {
      currentSub.mockResolvedValueOnce({ data: null, error: { message: "read failed" } });
      await expect(syncSubscriptionFromStripe(fakeSub({ metadata: { user_id: "user-1" } }))).rejects.toThrow(
        /read failed/
      );
      expect(upsert).not.toHaveBeenCalled();
    });
  });
});
