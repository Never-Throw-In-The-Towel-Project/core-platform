import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

// startAppTrial delegates the eligibility re-check + both writes to ONE atomic
// database function (public.start_app_trial). The function's own behaviour —
// one trial ever, never overwriting a Stripe row, the race — is proven live in
// the migration harness (supabase/tests/assertions.sql, section 38). Here we
// test the TS side: who may call it, what it sends, and how results map.
const rpc = vi.fn(
  (): Promise<{ data: string | null; error: { message: string } | null }> => Promise.resolve({ data: "ok", error: null })
);
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

const { DIRECT_COMPANY_ID } = await import("@/lib/tenant/constants");
const { TRIAL_DAYS } = await import("./plans");
const { startAppTrial } = await import("./trial");

const direct = { userId: "u1", companyId: DIRECT_COMPANY_ID, role: "employee" };

beforeEach(() => {
  vi.clearAllMocks();
  rpc.mockResolvedValue({ data: "ok", error: null });
});

describe("startAppTrial", () => {
  it("refuses a non-Direct member (partner employee) — they already have full access", async () => {
    const res = await startAppTrial({ userId: "u1", companyId: "partner-co", role: "employee" });
    expect(res).toEqual({ ok: false, reason: "not_eligible" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("refuses a non-employee role (e.g. ntitt_admin)", async () => {
    const res = await startAppTrial({ userId: "u1", companyId: DIRECT_COMPANY_ID, role: "ntitt_admin" });
    expect(res).toEqual({ ok: false, reason: "not_eligible" });
    expect(rpc).not.toHaveBeenCalled();
  });

  it("grants a fresh trial through the atomic function, ending TRIAL_DAYS from now", async () => {
    const before = Date.now();
    const res = await startAppTrial(direct);
    expect(res).toEqual({ ok: true });
    expect(rpc).toHaveBeenCalledTimes(1);
    const [fn, args] = rpc.mock.calls[0] as unknown as [string, { p_user_id: string; p_trial_end: string }];
    expect(fn).toBe("start_app_trial");
    expect(args.p_user_id).toBe("u1");
    const endMs = Date.parse(args.p_trial_end);
    const expected = before + TRIAL_DAYS * 86_400_000;
    expect(Math.abs(endMs - expected)).toBeLessThan(5_000);
  });

  it("maps already_used (one trial ever) to a refusal", async () => {
    rpc.mockResolvedValueOnce({ data: "already_used", error: null });
    expect(await startAppTrial(direct)).toEqual({ ok: false, reason: "already_used" });
  });

  it("maps already_subscribed (a Stripe subscription exists or won the race) to a refusal", async () => {
    rpc.mockResolvedValueOnce({ data: "already_subscribed", error: null });
    expect(await startAppTrial(direct)).toEqual({ ok: false, reason: "already_subscribed" });
  });

  it("returns error (no throw) when the database call fails", async () => {
    rpc.mockResolvedValueOnce({ data: null, error: { message: "db down" } });
    expect(await startAppTrial(direct)).toEqual({ ok: false, reason: "error" });
  });

  it("treats an unexpected result as an error, never as a grant", async () => {
    rpc.mockResolvedValueOnce({ data: "something_new", error: null });
    expect(await startAppTrial(direct)).toEqual({ ok: false, reason: "error" });
  });
});
