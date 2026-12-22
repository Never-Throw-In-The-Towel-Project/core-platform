import { describe, it, expect, vi, beforeEach } from "vitest";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe/client";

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
const maybeSingle = vi.fn(
  (): Promise<{ data: Record<string, unknown> | null; error?: { message: string } | null }> =>
    Promise.resolve({ data: null })
);
const selectEq = vi.fn(() => ({ maybeSingle }));
const select = vi.fn(() => ({ eq: selectEq }));
const fromMock = vi.fn(() => ({ upsert, update, select }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ from: fromMock }) }));

const { grantCompLicence, revokeCompanyLicence, mapCompanyRowFromStripe, syncCompanySubscriptionFromStripe, createCardCheckout, activateInvoiceLicence } =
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

describe("grantCompLicence (company already set up in Stripe)", () => {
  const terms = {
    companyId: "co-1",
    seats: 10,
    perHeadPricePence: 1000,
    interval: "month" as const,
    collectionMethod: "invoice" as const,
  };

  /** Stripe mock; `calls` records the order of every mutation. */
  function mockStripe(opts: { subs?: { id: string; status: string }[]; sessions?: { id: string }[]; cancelError?: Error } = {}) {
    const calls: string[] = [];
    const cancel = vi.fn(async (id: string) => {
      if (opts.cancelError) throw opts.cancelError;
      calls.push(`cancel:${id}`);
    });
    const expire = vi.fn(async (id: string) => void calls.push(`expire:${id}`));
    const listSubs = vi.fn(() => opts.subs ?? []);
    const listSessions = vi.fn(() => opts.sessions ?? []);
    vi.mocked(getStripe).mockReturnValue({
      subscriptions: { list: listSubs, cancel },
      checkout: { sessions: { list: listSessions, expire } },
    } as unknown as Stripe);
    return { calls, cancel, listSubs, listSessions };
  }

  it("ends all Stripe billing before writing the grant, and clears the subscription from the row", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_co1" } });
    const stripe = mockStripe({
      sessions: [{ id: "cs_open" }],
      subs: [
        { id: "sub_co1", status: "active" },
        { id: "sub_orphan", status: "past_due" },
        { id: "sub_dead", status: "incomplete_expired" },
      ],
    });
    upsert.mockImplementationOnce(() => {
      stripe.calls.push("upsert");
      return Promise.resolve({ error: null });
    });

    expect((await grantCompLicence(terms)).ok).toBe(true);

    expect(stripe.listSubs).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_co1" }));
    expect(stripe.listSessions).toHaveBeenCalledWith(expect.objectContaining({ customer: "cus_co1", status: "open" }));
    expect(stripe.calls).toEqual(["expire:cs_open", "cancel:sub_co1", "cancel:sub_orphan", "upsert"]);
    const payload = (upsert.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ status: "comp", stripe_subscription_id: null, current_period_end: null });
    // The customer is kept for a later paid conversion.
    expect(payload).not.toHaveProperty("stripe_customer_id");
  });

  it("refuses the grant and writes nothing when Stripe can't cancel", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_co1" } });
    mockStripe({ subs: [{ id: "sub_co1", status: "active" }], cancelError: new Error("stripe down") });
    expect(await grantCompLicence(terms)).toEqual({ ok: false, error: "stripe_cancel_failed" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("grants when the Stripe customer no longer exists (nothing left to bill)", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: "cus_gone" } });
    const { listSessions } = mockStripe();
    listSessions.mockImplementationOnce(() => {
      throw Object.assign(new Error("No such customer"), { code: "resource_missing", param: "customer" });
    });
    expect((await grantCompLicence(terms)).ok).toBe(true);
  });

  it("refuses the grant when the existing licence can't be read", async () => {
    maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "db down" } });
    expect(await grantCompLicence(terms)).toEqual({ ok: false, error: "db down" });
    expect(upsert).not.toHaveBeenCalled();
  });

  it("never touches Stripe for a company that was never set up there", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { stripe_customer_id: null } });
    expect((await grantCompLicence(terms)).ok).toBe(true);
    expect(getStripe).not.toHaveBeenCalled();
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

  it("opens a ~30-day grace window on a pause (status paused) — matches the resolver's documented lapse list", () => {
    const row = mapCompanyRowFromStripe(fakeSub({ status: "paused" }), null);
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

  it("ignores a stale terminal event from a subscription the row has already replaced", async () => {
    // Row currently points at sub_new; a late 'canceled' arrives for the old sub_old.
    maybeSingle.mockResolvedValueOnce({ data: { status: "active", grace_until: null, stripe_subscription_id: "sub_new" } });
    const res = await syncCompanySubscriptionFromStripe(fakeSub({ id: "sub_old", status: "canceled" }));
    expect(res).toMatchObject({ ok: true, reason: "stale_subscription" });
    // The live row is NOT overwritten with the dead sub's canceled state.
    expect(update).not.toHaveBeenCalled();
    expect(notifyCompanyPastDue).not.toHaveBeenCalled();
  });

  it.each(["canceled", "past_due", "incomplete", "paused"])(
    "never lets a '%s' subscription overwrite a complimentary grant",
    async (status) => {
      maybeSingle.mockResolvedValueOnce({ data: { status: "comp", grace_until: null, stripe_subscription_id: null } });
      expect((await syncCompanySubscriptionFromStripe(fakeSub({ status }))).ok).toBe(true);
      expect(update).not.toHaveBeenCalled();
      expect(notifyCompanyPastDue).not.toHaveBeenCalled();
    }
  );

  it("still converts a complimentary company to paid when a new subscription goes live", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { status: "comp", grace_until: null, stripe_subscription_id: null } });
    await syncCompanySubscriptionFromStripe(fakeSub({ id: "sub_new", status: "active" }));
    const payload = (update.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ status: "active", stripe_subscription_id: "sub_new" });
  });

  it("doesn't re-open access when the old sub's cancellation arrives after the comp grant was revoked", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { status: "canceled", grace_until: null, stripe_subscription_id: null } });
    const res = await syncCompanySubscriptionFromStripe(fakeSub({ status: "canceled" }));
    expect(res.reason).toBe("stale_subscription");
    expect(update).not.toHaveBeenCalled();
  });

  it("still applies a cancellation of the subscription on file", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { status: "active", grace_until: null, stripe_subscription_id: "sub_co1" } });
    await syncCompanySubscriptionFromStripe(fakeSub({ status: "canceled" }));
    const payload = (update.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ status: "canceled" });
  });

  it("throws (so Stripe retries) when the current row can't be read", async () => {
    maybeSingle.mockResolvedValueOnce({ data: null, error: { message: "db down" } });
    await expect(syncCompanySubscriptionFromStripe(fakeSub())).rejects.toThrow("db down");
    expect(update).not.toHaveBeenCalled();
  });

  it("cancels the superseded subscription when a new live one takes over (after updating the row)", async () => {
    maybeSingle.mockResolvedValueOnce({ data: { status: "active", grace_until: null, stripe_subscription_id: "sub_old" } });
    const cancel = vi.fn().mockResolvedValue({});
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { cancel } } as unknown as Stripe);

    const res = await syncCompanySubscriptionFromStripe(fakeSub({ id: "sub_new", status: "active" }));
    expect(res.ok).toBe(true);

    const payload = (update.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ stripe_subscription_id: "sub_new", status: "active" });
    expect(cancel).toHaveBeenCalledWith("sub_old");
  });
});

describe("activateInvoiceLicence (re-activation)", () => {
  it("cancels the previously-active subscription so the company isn't double-billed", async () => {
    // Existing licence carries an old Stripe sub + customer.
    const existingRow = { stripe_subscription_id: "sub_old", stripe_customer_id: "cus_co1" };
    maybeSingle.mockResolvedValueOnce({ data: existingRow }); // getCompanyLicence (previous sub lookup)
    maybeSingle.mockResolvedValueOnce({ data: existingRow }); // ensureCompanyCustomer

    const create = vi.fn().mockResolvedValue({
      id: "sub_new",
      status: "active",
      cancel_at_period_end: false,
      items: { data: [{ current_period_end: 1_900_000_000 }] },
    });
    const cancel = vi.fn().mockResolvedValue({});
    const priceCreate = vi.fn().mockResolvedValue({ id: "price_x" });
    vi.mocked(getStripe).mockReturnValue({
      subscriptions: { create, cancel },
      prices: { create: priceCreate },
    } as unknown as Stripe);

    const res = await activateInvoiceLicence({
      companyId: "co-1",
      seats: 10,
      perHeadPricePence: 1000,
      interval: "month",
      collectionMethod: "invoice",
      companyName: "Acme Ltd",
    });
    expect(res.ok).toBe(true);

    // New subscription created, old one cancelled, and the row holds the new id.
    expect(create).toHaveBeenCalled();
    expect(cancel).toHaveBeenCalledWith("sub_old");
    const payload = (upsert.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({ stripe_subscription_id: "sub_new", collection_method: "invoice" });
  });
});

describe("revokeCompanyLicence (paid — Stripe cancel fails)", () => {
  it("reports failure and leaves our DB unchanged, rather than claiming a cancel Stripe never recorded", async () => {
    // getCompanyLicence resolves a paid licence carrying a Stripe subscription id.
    maybeSingle.mockResolvedValueOnce({ data: { stripe_subscription_id: "sub_co1", status: "active" } });
    const stripeUpdate = vi.fn().mockRejectedValue(new Error("stripe down"));
    vi.mocked(getStripe).mockReturnValue({ subscriptions: { update: stripeUpdate } } as unknown as Stripe);

    const res = await revokeCompanyLicence("co-1");

    expect(res).toMatchObject({ ok: false, error: "stripe_cancel_failed" });
    expect(stripeUpdate).toHaveBeenCalledWith("sub_co1", { cancel_at_period_end: true });
    // Crucially: no DB write, so the webhook can't later revert a cancel we claimed.
    expect(update).not.toHaveBeenCalled();
  });
});

describe("createCardCheckout", () => {
  const baseInput = {
    seats: 10,
    perHeadPricePence: 1000,
    interval: "month" as const,
    collectionMethod: "card" as const,
    companyName: "Acme Ltd",
    baseUrl: "https://app.test",
  };

  it("does NOT downgrade a live licence to 'incomplete' while the Checkout is pending", async () => {
    // Existing LIVE licence (active; Stripe customer already on file).
    const liveLic = { status: "active", stripe_customer_id: "cus_co1", current_period_end: null, grace_until: null };
    maybeSingle.mockResolvedValueOnce({ data: liveLic }); // getCompanyLicence (existing)
    maybeSingle.mockResolvedValueOnce({ data: liveLic }); // ensureCompanyCustomer
    vi.mocked(getStripe).mockReturnValue({
      prices: { create: vi.fn().mockResolvedValue({ id: "price_x" }) },
      checkout: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://checkout.test/x" }) } },
    } as unknown as Stripe);

    const res = await createCardCheckout({ companyId: "co-1", ...baseInput });
    expect(res).toMatchObject({ ok: true, url: "https://checkout.test/x" });

    const payload = (upsert.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    // Terms + customer ARE updated...
    expect(payload).toMatchObject({
      company_id: "co-1",
      collection_method: "card",
      seats: 10,
      stripe_customer_id: "cus_co1",
    });
    // ...but the live access columns are left untouched for the webhook to advance.
    expect(payload).not.toHaveProperty("status");
    expect(payload).not.toHaveProperty("grace_until");
    expect(payload).not.toHaveProperty("cancel_at_period_end");
  });

  it("marks a brand-new (no live licence) activation 'incomplete', as before", async () => {
    maybeSingle.mockResolvedValueOnce({ data: null }); // getCompanyLicence (existing) → none
    maybeSingle.mockResolvedValueOnce({ data: null }); // ensureCompanyCustomer → none → create
    vi.mocked(getStripe).mockReturnValue({
      customers: { create: vi.fn().mockResolvedValue({ id: "cus_new" }) },
      prices: { create: vi.fn().mockResolvedValue({ id: "price_x" }) },
      checkout: { sessions: { create: vi.fn().mockResolvedValue({ url: "https://checkout.test/y" }) } },
    } as unknown as Stripe);

    const res = await createCardCheckout({ companyId: "co-1", ...baseInput });
    expect(res.ok).toBe(true);

    const payload = (upsert.mock.calls as unknown[][])[0][0] as Record<string, unknown>;
    expect(payload).toMatchObject({
      status: "incomplete",
      cancel_at_period_end: false,
      grace_until: null,
      stripe_customer_id: "cus_new",
    });
  });

  it("returns ok:false and creates NO Checkout session when the licence write fails (L9)", async () => {
    const liveLic = { status: "active", stripe_customer_id: "cus_co1", current_period_end: null, grace_until: null };
    maybeSingle.mockResolvedValueOnce({ data: liveLic }); // getCompanyLicence (existing)
    maybeSingle.mockResolvedValueOnce({ data: liveLic }); // ensureCompanyCustomer
    upsert.mockResolvedValueOnce({ error: { message: "db down" } });
    const sessionsCreate = vi.fn().mockResolvedValue({ url: "https://checkout.test/z" });
    vi.mocked(getStripe).mockReturnValue({
      prices: { create: vi.fn().mockResolvedValue({ id: "price_x" }) },
      checkout: { sessions: { create: sessionsCreate } },
    } as unknown as Stripe);

    const res = await createCardCheckout({ companyId: "co-1", ...baseInput });
    expect(res).toEqual({ ok: false, error: "db down" });
    expect(sessionsCreate).not.toHaveBeenCalled();
  });
});
