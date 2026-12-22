import { describe, it, expect, vi, beforeEach } from "vitest";
import type Stripe from "stripe";

vi.mock("server-only", () => ({}));

// I/O seams for runReconciliation. The pure planner needs none of these.
const list = vi.fn();
const retrieve = vi.fn();
vi.mock("@/lib/stripe/client", () => ({ getStripe: () => ({ subscriptions: { list, retrieve } }) }));

const tables: Record<string, unknown[]> = { subscriptions: [], company_subscriptions: [], billing_customers: [] };
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const b = {
        select: () => b,
        eq: () => b,
        not: () => b,
        order: () => b,
        range: () => Promise.resolve({ data: tables[table], error: null }),
      };
      return b;
    },
  }),
}));

const syncSubscriptionFromStripe = vi.fn();
const syncCompanySubscriptionFromStripe = vi.fn();
vi.mock("@/lib/billing/sync", async (orig) => ({
  ...(await orig<typeof import("./sync")>()),
  syncSubscriptionFromStripe: (...a: unknown[]) => syncSubscriptionFromStripe(...a),
}));
vi.mock("@/lib/billing/companyBilling", async (orig) => ({
  ...(await orig<typeof import("./companyBilling")>()),
  syncCompanySubscriptionFromStripe: (...a: unknown[]) => syncCompanySubscriptionFromStripe(...a),
}));

const { planReconciliation, runReconciliation } = await import("./reconcile");
type B2cRow = import("./reconcile").B2cRow;
type CompanyRow = import("./reconcile").CompanyRow;

const MONTHLY = "price_pro_month";
const ANNUAL = "price_pro_year";
const PERIOD_END = 1_800_000_000;

function sub(o: Partial<{ id: string; status: string; customer: string; price: string; metadata: Record<string, string>; cancel_at_period_end: boolean; period_end: number }> = {}): Stripe.Subscription {
  return {
    id: o.id ?? "sub_1",
    status: o.status ?? "active",
    customer: o.customer ?? "cus_1",
    metadata: o.metadata ?? {},
    cancel_at_period_end: o.cancel_at_period_end ?? false,
    trial_end: null,
    items: { data: [{ price: { id: o.price ?? MONTHLY }, current_period_end: o.period_end ?? PERIOD_END }] },
  } as unknown as Stripe.Subscription;
}

function memberRow(o: Partial<B2cRow> = {}): B2cRow {
  return {
    user_id: "u1",
    status: "active",
    price_id: MONTHLY,
    stripe_subscription_id: "sub_1",
    // Postgres' own timestamp format: must compare equal to Stripe's epoch.
    current_period_end: new Date(PERIOD_END * 1000).toISOString().replace(".000Z", "+00:00"),
    trial_end: null,
    cancel_at_period_end: false,
    ...o,
  };
}

function companyRow(o: Partial<CompanyRow> = {}): CompanyRow {
  return {
    company_id: "co_1",
    status: "active",
    stripe_subscription_id: "sub_co",
    stripe_customer_id: "cus_co",
    current_period_end: new Date(PERIOD_END * 1000).toISOString(),
    cancel_at_period_end: false,
    ...o,
  };
}

const plan = (i: Partial<Parameters<typeof planReconciliation>[0]>) =>
  planReconciliation({ stripeSubs: [], memberRows: [], companyRows: [], billingCustomers: [], ...i });

beforeEach(() => {
  vi.clearAllMocks();
  list.mockReset();
  retrieve.mockReset();
  vi.stubEnv("STRIPE_PRICE_PRO_MONTHLY", MONTHLY);
  vi.stubEnv("STRIPE_PRICE_PRO_ANNUAL", ANNUAL);
  tables.subscriptions = [];
  tables.company_subscriptions = [];
  tables.billing_customers = [];
});

describe("planReconciliation — members", () => {
  it("counts a matching row as in sync (Postgres vs Stripe timestamp formats compare equal)", () => {
    const p = plan({ stripeSubs: [sub()], memberRows: [memberRow()] });
    expect(p).toMatchObject({ inSync: 1, syncs: [], orphans: [], toRetrieve: [] });
  });

  it("flags drift field by field and schedules the webhook's sync", () => {
    const p = plan({
      stripeSubs: [sub({ status: "past_due", cancel_at_period_end: true, price: ANNUAL, period_end: PERIOD_END + 86400 })],
      memberRows: [memberRow()],
    });
    expect(p.syncs).toEqual([
      {
        path: "member",
        stripe_subscription_id: "sub_1",
        fields: ["status", "price_id", "current_period_end", "cancel_at_period_end"],
        reason: "drift",
      },
    ]);
  });

  it("schedules a sync for a live subscription we have no row for (missed checkout webhook), mapped via billing_customers", () => {
    const p = plan({ stripeSubs: [sub()], billingCustomers: [{ user_id: "u1", stripe_customer_id: "cus_1" }] });
    expect(p.syncs).toEqual([{ path: "member", stripe_subscription_id: "sub_1", fields: [], reason: "missing_row" }]);
  });

  it("alerts (never syncs) a live subscription it can't map to a member", () => {
    const p = plan({ stripeSubs: [sub({ customer: "cus_unknown" })] });
    expect(p.syncs).toEqual([]);
    expect(p.orphans).toEqual([{ kind: "unmapped_member_subscription", stripe_subscription_id: "sub_1", stripe_customer_id: "cus_unknown" }]);
  });

  it("alerts a live member subscription on a non-Pro price (e.g. the Portal offering another plan)", () => {
    const p = plan({ stripeSubs: [sub({ price: "price_other" })], memberRows: [memberRow({ price_id: "price_other" })] });
    expect(p.syncs).toEqual([]);
    expect(p.orphans[0]).toMatchObject({ kind: "unexpected_price", stripe_subscription_id: "sub_1" });
  });

  it("alerts two live subscriptions for one member instead of flip-flopping the row", () => {
    const p = plan({
      stripeSubs: [sub({ id: "sub_1" }), sub({ id: "sub_2", metadata: { user_id: "u1" } })],
      memberRows: [memberRow()],
    });
    expect(p.inSync).toBe(1);
    expect(p.syncs).toEqual([]);
    expect(p.orphans).toEqual([expect.objectContaining({ kind: "duplicate_live_subscription", stripe_subscription_id: "sub_2", user_id: "u1" })]);
  });

  it("syncs a new live subscription that replaces a dead one", () => {
    const p = plan({
      stripeSubs: [sub({ id: "sub_2", metadata: { user_id: "u1" } })],
      memberRows: [memberRow({ stripe_subscription_id: "sub_old", status: "canceled" })],
    });
    expect(p.syncs).toEqual([{ path: "member", stripe_subscription_id: "sub_2", fields: [], reason: "missing_row" }]);
  });

  it("alerts when our row and the subscription's metadata name different members", () => {
    const p = plan({ stripeSubs: [sub({ metadata: { user_id: "u2" } })], memberRows: [memberRow()] });
    expect(p.syncs).toEqual([]);
    expect(p.orphans[0]).toMatchObject({ kind: "member_mismatch", user_id: "u1" });
  });

  it("ignores a dead Stripe subscription we never tracked", () => {
    const p = plan({ stripeSubs: [sub({ status: "incomplete_expired", customer: "cus_unknown" })] });
    expect(p).toMatchObject({ syncs: [], orphans: [], inSync: 0 });
  });

  it("queues a live-looking row Stripe didn't list for an individual retrieve (missed `deleted`)", () => {
    const p = plan({ memberRows: [memberRow()] });
    expect(p.toRetrieve).toEqual([{ path: "member", stripe_subscription_id: "sub_1" }]);
  });

  it("leaves an already-canceled row alone", () => {
    const p = plan({ memberRows: [memberRow({ status: "canceled" })] });
    expect(p).toMatchObject({ toRetrieve: [], orphans: [] });
  });

  it("alerts a live Stripe-sourced row that has no subscription id", () => {
    const p = plan({ memberRows: [memberRow({ stripe_subscription_id: null })] });
    expect(p.orphans).toEqual([{ kind: "row_without_subscription_id", stripe_subscription_id: null, user_id: "u1" }]);
  });
});

describe("planReconciliation — companies", () => {
  it("routes by the company's customer even without metadata, and detects drift", () => {
    const p = plan({ stripeSubs: [sub({ id: "sub_co", customer: "cus_co", price: "price_company", status: "past_due" })], companyRows: [companyRow()] });
    expect(p.orphans).toEqual([]); // a company price is never an "unexpected_price"
    expect(p.syncs).toEqual([{ path: "company", stripe_subscription_id: "sub_co", fields: ["status"], reason: "drift" }]);
  });

  it("is in sync when nothing differs", () => {
    const p = plan({ stripeSubs: [sub({ id: "sub_co", customer: "cus_co", price: "price_company" })], companyRows: [companyRow()] });
    expect(p.inSync).toBe(1);
  });

  it("alerts a company subscription for a company we don't know", () => {
    const p = plan({ stripeSubs: [sub({ id: "sub_x", metadata: { company_id: "co_missing" } })] });
    expect(p.orphans[0]).toMatchObject({ kind: "unmapped_company_subscription", company_id: "co_missing" });
  });

  it("alerts (does NOT sync, which would cancel the other in Stripe) a second live company subscription", () => {
    const p = plan({
      stripeSubs: [sub({ id: "sub_co", customer: "cus_co" }), sub({ id: "sub_co2", customer: "cus_co" })],
      companyRows: [companyRow()],
    });
    expect(p.syncs).toEqual([]);
    expect(p.orphans[0]).toMatchObject({ kind: "duplicate_live_subscription", stripe_subscription_id: "sub_co2", company_id: "co_1" });
  });

  it("syncs a pending card checkout whose subscription webhook never arrived", () => {
    const p = plan({
      stripeSubs: [sub({ id: "sub_new", metadata: { company_id: "co_1" } })],
      companyRows: [companyRow({ status: "incomplete", stripe_subscription_id: null })],
    });
    expect(p.syncs).toEqual([{ path: "company", stripe_subscription_id: "sub_new", fields: [], reason: "missing_row" }]);
  });

  it("does not retrieve comp licences (no Stripe subscription)", () => {
    const p = plan({ companyRows: [companyRow({ status: "comp", stripe_subscription_id: null })] });
    expect(p.toRetrieve).toEqual([]);
  });
});

describe("runReconciliation", () => {
  function listing(subs: Stripe.Subscription[]) {
    list.mockReturnValue({
      async *[Symbol.asyncIterator]() {
        yield* subs;
      },
    });
  }

  it("fixes drift by syncing the subscription RE-FETCHED from Stripe, not the listed copy", async () => {
    listing([sub({ status: "past_due" })]);
    tables.subscriptions = [memberRow()];
    const fresh = sub({ status: "active", cancel_at_period_end: true });
    retrieve.mockResolvedValueOnce(fresh);
    syncSubscriptionFromStripe.mockResolvedValueOnce({ ok: true });

    const r = await runReconciliation({ dryRun: false });

    expect(retrieve).toHaveBeenCalledWith("sub_1");
    expect(syncSubscriptionFromStripe).toHaveBeenCalledWith(fresh);
    expect(r.synced).toHaveLength(1);
    expect(r.errors).toEqual([]);
  });

  it("writes nothing on a dry run", async () => {
    listing([sub({ status: "past_due" })]);
    tables.subscriptions = [memberRow()];
    const r = await runReconciliation({ dryRun: true });
    expect(syncSubscriptionFromStripe).not.toHaveBeenCalled();
    expect(retrieve).not.toHaveBeenCalled();
    expect(r.wouldSync).toHaveLength(1);
    expect(r.synced).toEqual([]);
  });

  it("syncs a row whose subscription was canceled in Stripe (missed `deleted`), found by retrieve", async () => {
    listing([]);
    tables.subscriptions = [memberRow()];
    const canceled = sub({ status: "canceled" });
    retrieve.mockResolvedValue(canceled);
    syncSubscriptionFromStripe.mockResolvedValueOnce({ ok: true });

    const r = await runReconciliation({ dryRun: false });

    expect(syncSubscriptionFromStripe).toHaveBeenCalledWith(canceled);
    expect(r.synced).toEqual([expect.objectContaining({ fields: ["status"], reason: "drift" })]);
  });

  it("alerts a row whose subscription doesn't exist in Stripe, without touching it", async () => {
    listing([]);
    tables.subscriptions = [memberRow()];
    retrieve.mockRejectedValueOnce(Object.assign(new Error("No such subscription"), { code: "resource_missing", statusCode: 404 }));

    const r = await runReconciliation({ dryRun: false });

    expect(syncSubscriptionFromStripe).not.toHaveBeenCalled();
    expect(r.orphans).toEqual([expect.objectContaining({ kind: "missing_in_stripe", stripe_subscription_id: "sub_1", user_id: "u1" })]);
  });

  it("reports a failing sync as an error, and a declined one as an orphan, and carries on", async () => {
    listing([sub({ id: "sub_1", status: "past_due" }), sub({ id: "sub_co", customer: "cus_co", status: "past_due" })]);
    tables.subscriptions = [memberRow()];
    tables.company_subscriptions = [companyRow()];
    retrieve.mockImplementation(async (id: string) => sub({ id, customer: id === "sub_co" ? "cus_co" : "cus_1", status: "past_due" }));
    syncSubscriptionFromStripe.mockRejectedValueOnce(new Error("db down"));
    syncCompanySubscriptionFromStripe.mockResolvedValueOnce({ ok: false, reason: "no_company" });

    const r = await runReconciliation({ dryRun: false });

    expect(r.errors).toEqual([{ stripe_subscription_id: "sub_1", cause: "Error: db down" }]);
    expect(r.orphans).toEqual([{ kind: "sync_declined", stripe_subscription_id: "sub_co", detail: "no_company" }]);
  });
});
