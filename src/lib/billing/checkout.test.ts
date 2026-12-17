import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const maybeSingle = vi.fn(
  (): Promise<{ data: Record<string, unknown> | null; error?: { message: string } | null }> =>
    Promise.resolve({ data: null })
);
const upsert = vi.fn((): Promise<{ error: { message: string } | null }> => Promise.resolve({ error: null }));
const fromMock = vi.fn(() => ({
  select: () => ({ eq: () => ({ maybeSingle }) }),
  upsert,
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: fromMock }) }));

const customersCreate = vi.fn((): Promise<{ id: string }> => Promise.resolve({ id: "cus_new" }));
vi.mock("@/lib/stripe/client", () => ({ getStripe: () => ({ customers: { create: customersCreate } }) }));

const { getOrCreateCustomer, getExistingCustomerId, hasLiveStripeSubscription, checkoutIdempotencyKey } = await import(
  "./checkout"
);

beforeEach(() => {
  vi.clearAllMocks();
  maybeSingle.mockResolvedValue({ data: null });
  upsert.mockResolvedValue({ error: null });
});

describe("getExistingCustomerId", () => {
  it("returns the stored id, or null when absent", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_abc" } });
    expect(await getExistingCustomerId("u1")).toBe("cus_abc");
    maybeSingle.mockResolvedValueOnce({ data: null });
    expect(await getExistingCustomerId("u1")).toBeNull();
  });
});

describe("getOrCreateCustomer", () => {
  it("reuses an existing customer without calling Stripe", async () => {
    maybeSingle.mockResolvedValue({ data: { stripe_customer_id: "cus_existing" } });
    const id = await getOrCreateCustomer("u1", "a@b.test");
    expect(id).toBe("cus_existing");
    expect(customersCreate).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("creates a Stripe customer (with user_id metadata) and persists the mapping when none exists", async () => {
    maybeSingle.mockResolvedValue({ data: null });
    const id = await getOrCreateCustomer("u1", "a@b.test");
    expect(id).toBe("cus_new");
    expect(customersCreate).toHaveBeenCalledWith(
      expect.objectContaining({ metadata: { user_id: "u1" } }),
      // M2/L9: per-user idempotency key — concurrent checkouts share one customer,
      // and a retry after a failed mapping write recovers the same customer.
      { idempotencyKey: "ntitt-customer-u1" }
    );
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: "u1", stripe_customer_id: "cus_new" }),
      { onConflict: "user_id" }
    );
  });

  it("throws (never returns an unrecorded customer) when persisting the mapping fails", async () => {
    upsert.mockResolvedValueOnce({ error: { message: "db down" } });
    await expect(getOrCreateCustomer("u1", "a@b.test")).rejects.toThrow(/db down/);
  });
});

describe("hasLiveStripeSubscription (M2 — no second subscription)", () => {
  it.each(["active", "trialing", "past_due", "unpaid", "incomplete", "paused"])(
    "is TRUE for a Stripe subscription that is %s",
    async (status) => {
      maybeSingle.mockResolvedValueOnce({ data: { source: "stripe", status } });
      expect(await hasLiveStripeSubscription("u1")).toBe(true);
    }
  );

  it.each(["canceled", "incomplete_expired"])("is FALSE for a dead Stripe subscription (%s)", async (status) => {
    maybeSingle.mockResolvedValueOnce({ data: { source: "stripe", status } });
    expect(await hasLiveStripeSubscription("u1")).toBe(false);
  });

  it("is FALSE for an app trial (converting a trial to paid is the normal path)", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { source: "app_trial", status: "trialing" } });
    expect(await hasLiveStripeSubscription("u1")).toBe(false);
  });

  it("is FALSE with no subscription row", async () => {
    maybeSingle.mockResolvedValueOnce({ data: null });
    expect(await hasLiveStripeSubscription("u1")).toBe(false);
  });

  it("THROWS on a lookup failure, so checkout fails closed instead of risking a duplicate", async () => {
    maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "db down" } });
    await expect(hasLiveStripeSubscription("u1")).rejects.toThrow(/db down/);
  });
});

describe("checkoutIdempotencyKey", () => {
  it("is stable within a minute and per user + interval", () => {
    const t = 1_800_000_000_000;
    expect(checkoutIdempotencyKey("u1", "month", t)).toBe(checkoutIdempotencyKey("u1", "month", t + 59_000 - (t % 60_000)));
    expect(checkoutIdempotencyKey("u1", "month", t)).not.toBe(checkoutIdempotencyKey("u1", "year", t));
    expect(checkoutIdempotencyKey("u1", "month", t)).not.toBe(checkoutIdempotencyKey("u2", "month", t));
    expect(checkoutIdempotencyKey("u1", "month", t)).not.toBe(checkoutIdempotencyKey("u1", "month", t + 60_000));
  });
});
