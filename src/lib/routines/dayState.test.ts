import { describe, it, expect, vi } from "vitest";
import { createClient } from "@/lib/supabase/server";

// dayState.ts is server-only and imports the Supabase server client (which
// pulls in next/headers). resolveHomePhase itself is pure, so stub both out of
// the way -- same approach as brain.test.ts.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));

const { resolveHomePhase, getActiveDayCount } = await import("./dayState");

// A chainable builder whose paged read (.range) resolves to the given rows —
// enough for getActiveDayCount, which pages morning_entries + night_entries.
function clientReturning(morning: string[], night: string[]) {
  const page = (dates: string[]) => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      not: () => chain,
      order: () => chain,
      range: () => Promise.resolve({ data: dates.map((entry_date) => ({ entry_date })), error: null }),
    };
    return chain;
  };
  return { from: (table: string) => page(table === "morning_entries" ? morning : night) };
}

// resolveHomePhase is pure (now, timeZone) -> phase. These fix the Saturday
// anchor added for the Weekly Review (Saturday is the day's focus all day,
// openable Fri-Sun) while proving Sunday and the Mon-Fri weekdays keep their
// existing time-of-day behaviour. All dates below are real: 2026-11-07 is a
// Saturday, -08 a Sunday, -10 a Tuesday; times are UTC and the zone is UTC.
describe("resolveHomePhase", () => {
  it("anchors the whole of Saturday to the Weekly Review, at every hour", () => {
    for (const hour of ["06", "11", "14", "19", "23"]) {
      const phase = resolveHomePhase(new Date(`2026-11-07T${hour}:00:00Z`), "UTC");
      expect(phase).toEqual({ kind: "weekly_review" });
    }
  });

  it("makes Set Up Sunday the midday journal, on the usual morning/night cutovers", () => {
    expect(resolveHomePhase(new Date("2026-11-08T08:00:00Z"), "UTC")).toEqual({ kind: "morning" });
    expect(resolveHomePhase(new Date("2026-11-08T11:59:00Z"), "UTC")).toEqual({ kind: "morning" });
    expect(resolveHomePhase(new Date("2026-11-08T12:00:00Z"), "UTC")).toEqual({ kind: "sunday_setup" });
    expect(resolveHomePhase(new Date("2026-11-08T14:00:00Z"), "UTC")).toEqual({ kind: "sunday_setup" });
    expect(resolveHomePhase(new Date("2026-11-08T18:59:00Z"), "UTC")).toEqual({ kind: "sunday_setup" });
    expect(resolveHomePhase(new Date("2026-11-08T19:00:00Z"), "UTC")).toEqual({ kind: "night" });
    expect(resolveHomePhase(new Date("2026-11-08T21:00:00Z"), "UTC")).toEqual({ kind: "night" });
  });

  it("resolves Sunday in the member's own timezone, not the server's", () => {
    // 2026-11-07 23:30 UTC is still Saturday in UTC but already Sunday
    // 12:30 in Auckland (UTC+13 in November) -- Set Up Sunday there.
    const instant = new Date("2026-11-07T23:30:00Z");
    expect(resolveHomePhase(instant, "UTC")).toEqual({ kind: "weekly_review" });
    expect(resolveHomePhase(instant, "Pacific/Auckland")).toEqual({ kind: "sunday_setup" });
  });

  it("keeps a Mon-Fri weekday on morning/themed/night", () => {
    // Tuesday 2026-11-10.
    expect(resolveHomePhase(new Date("2026-11-10T08:00:00Z"), "UTC")).toEqual({ kind: "morning" });
    expect(resolveHomePhase(new Date("2026-11-10T14:00:00Z"), "UTC")).toEqual({
      kind: "themed",
      weekday: "tuesday",
    });
    expect(resolveHomePhase(new Date("2026-11-10T21:00:00Z"), "UTC")).toEqual({ kind: "night" });
  });
});

describe("getActiveDayCount", () => {
  it("counts DISTINCT calendar dates across morning + night entries (paged)", async () => {
    vi.mocked(createClient).mockResolvedValue(
      clientReturning(["2026-11-01", "2026-11-02", "2026-11-02"], ["2026-11-02", "2026-11-03"]) as never
    );
    // Distinct dates: 11-01, 11-02, 11-03 → 3 (duplicates and the cross-table
    // overlap on 11-02 are deduped).
    await expect(getActiveDayCount("u1")).resolves.toBe(3);
  });

  it("degrades to 0 when the client throws — a safe fallback that never advances a streak", async () => {
    vi.mocked(createClient).mockImplementation(() => {
      throw new Error("missing url/key");
    });
    await expect(getActiveDayCount("u1")).resolves.toBe(0);
  });
});
