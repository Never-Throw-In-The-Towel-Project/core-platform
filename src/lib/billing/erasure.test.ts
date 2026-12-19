import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const maybeSingle = vi.fn(
  (): Promise<{ data: { stripe_customer_id: string | null } | null; error: { message: string } | null }> =>
    Promise.resolve({ data: null, error: null })
);
const eq = vi.fn(() => ({ maybeSingle }));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => ({ select: () => ({ eq }) }) }),
}));

const customersDel = vi.fn((): Promise<unknown> => Promise.resolve({ id: "cus_1", deleted: true }));
const isStripeConfigured = vi.fn(() => true);
vi.mock("@/lib/stripe/client", () => ({
  getStripe: () => ({ customers: { del: customersDel } }),
  isStripeConfigured: () => isStripeConfigured(),
}));

const { endStripeBillingForUser } = await import("./erasure");

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  maybeSingle.mockResolvedValue({ data: null, error: null });
  isStripeConfigured.mockReturnValue(true);
});

describe("endStripeBillingForUser (H2 — account deletion must stop billing)", () => {
  it("does nothing in Stripe for a member who never reached Checkout", async () => {
    expect(await endStripeBillingForUser("u1")).toEqual({ ok: true, hadCustomer: false });
    expect(customersDel).not.toHaveBeenCalled();
    expect(eq).toHaveBeenCalledWith("user_id", "u1");
  });

  it("needs no Stripe for a member with no customer, even when Stripe isn't configured", async () => {
    isStripeConfigured.mockReturnValue(false);
    expect(await endStripeBillingForUser("u1")).toEqual({ ok: true, hadCustomer: false });
  });

  it("deletes the member's Stripe customer (cancelling every subscription immediately)", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_1" }, error: null });
    expect(await endStripeBillingForUser("u1")).toEqual({ ok: true, hadCustomer: true });
    expect(customersDel).toHaveBeenCalledWith("cus_1");
  });

  it("treats an already-deleted customer as success (nothing left to bill)", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_1" }, error: null });
    customersDel.mockRejectedValueOnce(Object.assign(new Error("No such customer"), { code: "resource_missing" }));
    expect(await endStripeBillingForUser("u1")).toEqual({ ok: true, hadCustomer: true });
  });

  it("FAILS CLOSED when Stripe errors — the caller must not delete the account", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_1" }, error: null });
    customersDel.mockRejectedValueOnce(Object.assign(new Error("Stripe is down"), { code: "api_error" }));
    expect(await endStripeBillingForUser("u1")).toEqual({ ok: false, reason: "stripe_failed" });
  });

  it("FAILS CLOSED when the member has a customer but Stripe isn't configured", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_1" }, error: null });
    isStripeConfigured.mockReturnValue(false);
    expect(await endStripeBillingForUser("u1")).toEqual({ ok: false, reason: "stripe_failed" });
    expect(customersDel).not.toHaveBeenCalled();
  });

  it("FAILS CLOSED when the customer lookup itself fails (can't prove there's nothing to cancel)", async () => {
    maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "db down" } });
    expect(await endStripeBillingForUser("u1")).toEqual({ ok: false, reason: "lookup_failed" });
    expect(customersDel).not.toHaveBeenCalled();
  });
});
