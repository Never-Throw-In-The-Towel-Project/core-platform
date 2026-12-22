import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
const sendBrandedEmail = vi.fn();
vi.mock("@/lib/email/brevo", () => ({ sendBrandedEmail }));

const { buildReconcileAlertEmail, sendReconcileAlert } = await import("./reconcileAlert");
type Report = import("./reconcile").ReconcileReport;

const report = (o: Partial<Report> = {}): Report => ({
  dryRun: false,
  stripeSubscriptions: 10,
  inSync: 10,
  synced: [],
  wouldSync: [],
  orphans: [],
  errors: [],
  ...o,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("OPS_ALERT_EMAIL", "ops@example.test");
  sendBrandedEmail.mockResolvedValue({ ok: true });
});

describe("reconcile alert email", () => {
  it("sends nothing on a clean night", async () => {
    expect(buildReconcileAlertEmail(report())).toBeNull();
    expect(await sendReconcileAlert(report())).toBe("nothing_to_send");
    expect(sendBrandedEmail).not.toHaveBeenCalled();
  });

  it("sends nothing on a dry run, even with findings", async () => {
    const r = report({ dryRun: true, orphans: [{ kind: "unexpected_price", stripe_subscription_id: "sub_1" }] });
    expect(await sendReconcileAlert(r)).toBe("nothing_to_send");
  });

  it("emails OPS_ALERT_EMAIL once, listing orphans and errors, when something needs a look", async () => {
    const r = report({
      orphans: [{ kind: "missing_in_stripe", stripe_subscription_id: "sub_gone", user_id: "u1" }],
      errors: [{ stripe_subscription_id: "sub_err", cause: "Error: db down" }],
    });
    expect(await sendReconcileAlert(r)).toBe("sent");
    expect(sendBrandedEmail).toHaveBeenCalledTimes(1);
    const arg = sendBrandedEmail.mock.calls[0][0];
    expect(arg.to).toBe("ops@example.test");
    expect(arg.subject).toBe("Stripe check: 2 items need a look");
    expect(arg.text).toContain("missing_in_stripe — sub_gone");
    expect(arg.text).toContain("sub_err — Error: db down");
  });

  it("emails about drift it fixed (a sign a webhook was missed)", async () => {
    const r = report({ synced: [{ path: "member", stripe_subscription_id: "sub_1", fields: ["status"], reason: "drift" }] });
    const email = buildReconcileAlertEmail(r)!;
    expect(email.subject).toBe("Stripe check: fixed 1 subscription that had drifted");
    expect(email.text).toContain("Fixed: member sub_1 (drift: status)");
  });

  it("lists at most 20 of each and points to the logs for the rest", () => {
    const orphans = Array.from({ length: 25 }, (_, i) => ({ kind: "unexpected_price" as const, stripe_subscription_id: `sub_${i}` }));
    const text = buildReconcileAlertEmail(report({ orphans }))!.text;
    expect(text).toContain("sub_19");
    expect(text).not.toContain("sub_20 ");
    expect(text).toContain("stripe_reconcile_alert");
  });

  it("stays silent (logs only) without OPS_ALERT_EMAIL", async () => {
    vi.stubEnv("OPS_ALERT_EMAIL", "");
    const r = report({ orphans: [{ kind: "unexpected_price", stripe_subscription_id: "sub_1" }] });
    expect(await sendReconcileAlert(r)).toBe("no_recipient");
    expect(sendBrandedEmail).not.toHaveBeenCalled();
  });

  it("never throws when sending fails", async () => {
    sendBrandedEmail.mockRejectedValueOnce(new Error("brevo down"));
    const r = report({ orphans: [{ kind: "unexpected_price", stripe_subscription_id: "sub_1" }] });
    expect(await sendReconcileAlert(r)).toBe("failed");
  });
});
