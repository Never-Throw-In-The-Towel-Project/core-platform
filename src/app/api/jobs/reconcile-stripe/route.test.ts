import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

const runReconciliation = vi.fn();
vi.mock("@/lib/billing/reconcile", () => ({ runReconciliation }));

let stripeConfigured = true;
vi.mock("@/lib/stripe/client", () => ({ isStripeConfigured: () => stripeConfigured }));

const sendReconcileAlert = vi.fn();
vi.mock("@/lib/billing/reconcileAlert", () => ({ sendReconcileAlert }));

const { GET } = await import("./route");

const SECRET = "cron-secret-test";
const req = (query = "", auth: string | null = `Bearer ${SECRET}`) =>
  new NextRequest(`https://app.test/api/jobs/reconcile-stripe${query}`, {
    headers: auth ? { authorization: auth } : {},
  });

const emptyReport = (o = {}) => ({
  dryRun: false,
  stripeSubscriptions: 0,
  inSync: 0,
  synced: [],
  wouldSync: [],
  orphans: [],
  errors: [],
  ...o,
});

function loggedEvents(spy: unknown): Array<Record<string, unknown>> {
  return (spy as { mock: { calls: unknown[][] } }).mock.calls
    .map((c) => c[0])
    .filter((x): x is string => typeof x === "string" && x.startsWith("{"))
    .map((x) => JSON.parse(x));
}

beforeEach(() => {
  vi.clearAllMocks();
  stripeConfigured = true;
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("STRIPE_PRICE_PRO_MONTHLY", "price_m");
  vi.stubEnv("STRIPE_PRICE_PRO_ANNUAL", "price_y");
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  runReconciliation.mockResolvedValue(emptyReport());
  sendReconcileAlert.mockResolvedValue("nothing_to_send");
});

describe("reconcile-stripe job", () => {
  it("is scheduled nightly in vercel.json", () => {
    const crons = JSON.parse(readFileSync("vercel.json", "utf8")).crons as Array<{ path: string; schedule: string }>;
    expect(crons).toContainEqual({ path: "/api/jobs/reconcile-stripe", schedule: "0 4 * * *" });
  });

  it("401s without the CRON_SECRET bearer, and with a wrong one", async () => {
    expect((await GET(req("", null))).status).toBe(401);
    expect((await GET(req("", "Bearer nope-nope-nope-xx"))).status).toBe(401);
    expect(runReconciliation).not.toHaveBeenCalled();
  });

  it("fails closed when CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(req("", "Bearer "))).status).toBe(401);
    expect(runReconciliation).not.toHaveBeenCalled();
  });

  it("skips (200) when Stripe isn't configured on the deployment", async () => {
    stripeConfigured = false;
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ skipped: "stripe_not_configured" });
    expect(runReconciliation).not.toHaveBeenCalled();
  });

  it("500s when the Pro price ids are missing, rather than flagging every member", async () => {
    vi.stubEnv("STRIPE_PRICE_PRO_ANNUAL", "");
    expect((await GET(req())).status).toBe(500);
    expect(runReconciliation).not.toHaveBeenCalled();
  });

  it("passes dryRun through", async () => {
    await GET(req("?dryRun=1"));
    expect(runReconciliation).toHaveBeenCalledWith({ dryRun: true });
  });

  it("logs one stripe_reconcile_alert per orphan plus a summary", async () => {
    runReconciliation.mockResolvedValueOnce(
      emptyReport({
        stripeSubscriptions: 3,
        inSync: 1,
        orphans: [
          { kind: "unmapped_member_subscription", stripe_subscription_id: "sub_a" },
          { kind: "missing_in_stripe", stripe_subscription_id: "sub_b", user_id: "u1" },
        ],
      })
    );
    const res = await GET(req());
    expect(res.status).toBe(200);
    const events = loggedEvents(console.error);
    expect(events.filter((e) => e.event === "stripe_reconcile_alert")).toEqual([
      expect.objectContaining({ kind: "unmapped_member_subscription", stripe_subscription_id: "sub_a" }),
      expect.objectContaining({ kind: "missing_in_stripe", stripe_subscription_id: "sub_b" }),
    ]);
    expect(events).toContainEqual(expect.objectContaining({ event: "stripe_reconcile_summary", orphans: 2, in_sync: 1 }));
  });

  it("caps alert lines at 100 but reports the full count", async () => {
    const orphans = Array.from({ length: 150 }, (_, i) => ({ kind: "unexpected_price", stripe_subscription_id: `sub_${i}` }));
    runReconciliation.mockResolvedValueOnce(emptyReport({ orphans }));
    await GET(req());
    const events = loggedEvents(console.error);
    expect(events.filter((e) => e.event === "stripe_reconcile_alert")).toHaveLength(100);
    expect(events).toContainEqual(expect.objectContaining({ event: "stripe_reconcile_summary", orphans: 150 }));
  });

  it("500s when the run hit errors, so the cron shows as failed", async () => {
    runReconciliation.mockResolvedValueOnce(emptyReport({ errors: [{ stripe_subscription_id: "sub_1", cause: "x" }] }));
    expect((await GET(req())).status).toBe(500);
  });

  it("500s with a structured failure line when loading fails", async () => {
    runReconciliation.mockRejectedValueOnce(new Error("Stripe unavailable"));
    expect((await GET(req())).status).toBe(500);
    expect(loggedEvents(console.error)).toContainEqual(expect.objectContaining({ event: "stripe_reconcile_failed", reason: "load_failed" }));
  });

  it("hands every completed run's report to the alert email and logs the outcome", async () => {
    const report = emptyReport({ orphans: [{ kind: "unexpected_price", stripe_subscription_id: "sub_1" }] });
    runReconciliation.mockResolvedValueOnce(report);
    sendReconcileAlert.mockResolvedValueOnce("sent");
    await GET(req());
    expect(sendReconcileAlert).toHaveBeenCalledWith(report);
    expect(loggedEvents(console.error)).toContainEqual(expect.objectContaining({ event: "stripe_reconcile_summary", alert_email: "sent" }));
  });
});
