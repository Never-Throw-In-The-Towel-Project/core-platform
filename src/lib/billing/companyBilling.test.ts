import { describe, it, expect, vi, beforeEach } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/stripe/client", () => ({ getStripe: vi.fn() }));

// The sync fires a past-due alert through notifications; mock it to assert the
// transition and keep Brevo out of the test.
const notifyCompanyPastDue = vi.fn((): Promise<void> => Promise.resolve());
vi.mock("@/lib/billing/notifications", () => ({ notifyCompanyPastDue }));

// Mock the service-role admin client: record upserts/updates, control reads.
const upsert = vi.fn((): Promise<{ error: { message: string } | null }> => Promise.resolve({ error: null }));
const updateEq = vi.fn((): Promise<{ error: { message: string } | null }> => Promise.resolve({ error: null }));
const update = vi.fn(() => ({ eq: updateEq }));
const maybeSingle = vi.fn((): Promise<{ data: Record<string, unknown> | null }> => Promise.resolve({ data: null }));
const selectEq = vi.fn(() => ({ maybeSingle }));
const select = vi.fn(() => ({ eq: selectEq }));
const fromMock = vi.fn(() => ({ upsert, update, select }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: fromMock }) }));

const { grantCompLicence, revokeCompanyLicence, mapCompanyRowFromStripe, syncCompanySubscriptionFromStripe } =
  await import("./companyBilling");
const { DIRECT_COMPANY_ID } = await import("@/lib/tenant/constants");

function fakeSub(overrides: Record<string, unknown> = {}): Stripe.Subscription {
  return {
    id: "sub_co1",
    status: "active",
    customer: "cus_co1",
    cancel_at_period_end: false,
    metadata: { company_id: "co-1" },
    items: { data: [{ current_period_end: 1_900_000_000 }] },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("grantCompLicence", () => {
  it("upserts a 'comp' licence carrying the given terms, with no lapse", async () => {
    const res = await grantCompLicence({
      companyId: "co-1",
      seats: 50,
      perHeadPricePence: 2000,
      interval: "month",
      collectionMethod: "invoice",
    });
    expect(res.ok).toBe(true);
    const payload = (upsert.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ company_id: "co-1", status: "comp", seats: 50, grace_until: null });
  });

  it("rejects the DIRECT company and non-positive seats", async () => {
    expect(
      (await grantCompLicence({ companyId: DIRECT_COMPANY_ID, seats: 1, perHeadPricePence: 0, interval: "month", collectionMethod: "invoice" })).ok
    ).toBe(false);
    expect(
      (await grantCompLicence({ companyId: "co-1", seats: 0, perHeadPricePence: 0, interval: "month", collectionMethod: "invoice" })).ok
    ).toBe(false);
    expect(upsert).not.toHaveBeenCalled();
  });
});

describe("revokeCompanyLicence (comp grant — no Stripe sub)", () => {
  it("cancels immediately with no grace", async () => {
    // getCompanyLicence → maybeSingle default {data:null} → no stripe sub.
    const res = await revokeCompanyLicence("co-1");
    expect(res.ok).toBe(true);
    const payload = (update.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ status: "canceled", grace_until: null, cancel_at_period_end: false });
    expect(updateEq).toHaveBeenCalledWith("company_id", "co-1");
  });
});

describe("mapCompanyRowFromStripe", () => {
  it("a healthy status carries no grace and reads the item period end", () => {
    const row = mapCompanyRowFromStripe(fakeSub({ status: "active" }), null);
    expect(row.status).toBe("active");
    expect(row.grace_until).toBeNull();
    expect(row.current_period_end).toBe(new Date(1_900_000_000 * 1000).toISOString());
  });

  it("opens a ~30-day grace window on a payment-failure lapse (past_due)", () => {
    const row = mapCompanyRowFromStripe(fakeSub({ status: "past_due" }), null);
    const ms = Date.parse(row.grace_until as string) - Date.now();
    expect(ms).toBeGreaterThan(29 * 86_400_000);
    expect(ms).toBeLessThan(31 * 86_400_000);
  });

  it("keeps an already-open grace window rather than resetting it", () => {
    const existing = new Date(Date.now() + 5 * 86_400_000).toISOString();
    const row = mapCompanyRowFromStripe(fakeSub({ status: "past_due" }), existing);
    expect(row.grace_until).toBe(existing);
  });

  it("a cancellation opens a ~30-day grace window (on top of any paid period left)", () => {
    const row = mapCompanyRowFromStripe(fakeSub({ status: "canceled" }), null);
    const ms = Date.parse(row.grace_until as string) - Date.now();
    expect(ms).toBeGreaterThan(29 * 86_400_000);
    expect(ms).toBeLessThan(31 * 86_400_000);
  });
});

describe("syncCompanySubscriptionFromStripe", () => {
  it("updates the row (not the terms) and alerts on the past_due transition", async () => {
    const res = await syncCompanySubscriptionFromStripe(fakeSub({ status: "past_due" }));
    expect(res.ok).toBe(true);
    const payload = (update.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ status: "past_due", stripe_subscription_id: "sub_co1" });
    // The terms (seats / rate / interval) are never in the sync payload.
    expect(payload).not.toHaveProperty("seats");
    expect(updateEq).toHaveBeenCalledWith("company_id", "co-1");
    expect(notifyCompanyPastDue).toHaveBeenCalledWith("co-1");
  });

  it("does not alert when the status is healthy (no past_due transition)", async () => {
    await syncCompanySubscriptionFromStripe(fakeSub({ status: "active" }));
    expect(notifyCompanyPastDue).not.toHaveBeenCalled();
  });

  it("returns ok:false (no update) when the company can't be resolved", async () => {
    const res = await syncCompanySubscriptionFromStripe(fakeSub({ metadata: {}, customer: "cus_unknown" }));
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_company");
    expect(update).not.toHaveBeenCalled();
  });
});
