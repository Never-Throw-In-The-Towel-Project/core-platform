import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
const postChatAlert = vi.fn();
vi.mock("@/lib/ops/chatAlert", () => ({ postChatAlert }));

const { buildReconcileAlertText, sendReconcileAlert } = await import("./reconcileAlert");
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
  postChatAlert.mockResolvedValue("sent");
});

describe("reconcile alert to Google Chat", () => {
  it("posts nothing on a clean night", async () => {
    expect(buildReconcileAlertText(report())).toBeNull();
    expect(await sendReconcileAlert(report())).toBe("nothing_to_send");
    expect(postChatAlert).not.toHaveBeenCalled();
  });

  it("posts nothing on a dry run, even with findings", async () => {
    const r = report({ dryRun: true, orphans: [{ kind: "unexpected_price", stripe_subscription_id: "sub_1" }] });
    expect(await sendReconcileAlert(r)).toBe("nothing_to_send");
  });

  it("posts ONE message listing what needs a look", async () => {
    const r = report({
      orphans: [{ kind: "missing_in_stripe", stripe_subscription_id: "sub_gone", user_id: "u1" }],
      errors: [{ stripe_subscription_id: "sub_err", cause: "Error: db down" }],
    });
    expect(await sendReconcileAlert(r)).toBe("sent");
    expect(postChatAlert).toHaveBeenCalledTimes(1);
    const text = postChatAlert.mock.calls[0][0] as string;
    expect(text).toContain("2 items need a look");
    expect(text).toContain("• missing_in_stripe: sub_gone");
    expect(text).toContain("• error: sub_err: Error: db down");
  });

  it("reports drift it fixed (a sign a webhook was missed)", () => {
    const text = buildReconcileAlertText(
      report({ synced: [{ path: "member", stripe_subscription_id: "sub_1", fields: ["status"], reason: "drift" }] })
    )!;
    expect(text).toContain("fixed 1 subscription that had drifted");
    expect(text).toContain("• fixed member sub_1 (drift: status)");
  });

  it("lists at most 15 of each and points to the logs for the rest", () => {
    const orphans = Array.from({ length: 20 }, (_, i) => ({ kind: "unexpected_price" as const, stripe_subscription_id: `sub_${i}` }));
    const text = buildReconcileAlertText(report({ orphans }))!;
    expect(text).toContain("sub_14");
    expect(text).not.toContain("sub_15");
    expect(text).toContain("stripe_reconcile_alert");
  });
});
