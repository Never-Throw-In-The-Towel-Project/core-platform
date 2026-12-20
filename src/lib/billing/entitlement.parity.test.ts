import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Parity guard for the paywall. The SAME case table is evaluated by the SQL
// mirror public.has_full_access() in supabase/tests/assertions.sql (run as each
// member, live, against RLS). If either implementation drifts from the table,
// CI fails — so the app and the database can never disagree about who is Pro.

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/dal", () => ({ getProfile: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn() }));

const { resolveMemberEntitlement } = await import("./entitlement");
const { DIRECT_COMPANY_ID } = await import("@/lib/tenant/constants");

type Case = {
  name: string;
  role: "employee" | "hr_admin" | "ntitt_admin";
  company: "direct" | "partner";
  sub: { status: string; trial_end_days: number | null; current_period_end_days: number | null } | null;
  company_sub: { status: string; current_period_end_days: number | null; grace_until_days: number | null } | null;
  expected: "full" | "freemium";
};

const table = JSON.parse(
  readFileSync(join(process.cwd(), "supabase/tests/entitlement_cases.json"), "utf8")
) as { cases: Case[] };

const DAY = 86_400_000;
const at = (days: number | null) => (days === null ? null : new Date(Date.now() + days * DAY).toISOString());

describe("entitlement parity (shared with the SQL has_full_access())", () => {
  it("has a meaningful number of cases", () => {
    expect(table.cases.length).toBeGreaterThanOrEqual(25);
  });

  it.each(table.cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
    const profile = {
      role: c.role,
      company_id: c.company === "direct" ? DIRECT_COMPANY_ID : "11111111-1111-1111-1111-111111111111",
    };
    const ownSub = c.sub
      ? { status: c.sub.status, trial_end: at(c.sub.trial_end_days), current_period_end: at(c.sub.current_period_end_days) }
      : null;
    const companySub = c.company_sub
      ? {
          status: c.company_sub.status,
          current_period_end: at(c.company_sub.current_period_end_days),
          grace_until: at(c.company_sub.grace_until_days),
        }
      : null;
    // Cast: the case table carries Stripe status strings; the row types narrow them.
    expect(resolveMemberEntitlement(profile, ownSub as never, companySub as never)).toBe(c.expected);
  });
});
