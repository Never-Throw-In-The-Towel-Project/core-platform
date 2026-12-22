import "server-only";
import { createClient } from "@/lib/supabase/server";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import { catchUpEligibleWeekdays, getMondayOfWeek, localHour, weekdayNameOrWeekend, type TimeZone } from "./dates";
import type { Weekday } from "@/types/database";

// Home-screen phase resolution, per the brief: Morning Routine "at the top
// of the home screen before midday", the themed check-in "becomes the main
// screen" after midday, Night Routine "at the top of the home screen after
// 7pm". The themed check-ins exist Mon-Fri; Saturday is anchored to the Weekly
// Review and Sunday's midday is Set Up Sunday -- its own day's journal (stored
// separately from the themed check-ins; see docs/ARCHITECTURE.md).
export type HomePhase =
  | { kind: "morning" }
  | { kind: "themed"; weekday: Weekday }
  // Saturday: the Weekly Review is the planner's focus for the whole day (not
  // just midday). The review itself stays openable Fri-Sun -- see the server
  // gate in lib/actions/weeklyReview.ts; this only anchors it to Saturday on
  // the Today board, per the brief.
  | { kind: "weekly_review" }
  // Sunday midday: Set Up Sunday is the day's journal, the main card exactly
  // like a Mon-Fri check-in. Morning/Night keep their usual cutovers.
  | { kind: "sunday_setup" }
  | { kind: "night" };

export function resolveHomePhase(now: Date, timeZone: TimeZone): HomePhase {
  const weekday = weekdayNameOrWeekend(now, timeZone);

  // Saturday is anchored to the Weekly Review all day -- it's the day's focus
  // on the planner. The daily Morning/Night routines still appear as rows
  // beneath the hero (the home page adds every row the hero isn't), so nothing
  // is lost; Saturday just leads with "review your week" instead of a generic
  // weekend card.
  if (weekday === "saturday") return { kind: "weekly_review" };

  const hour = localHour(now, timeZone);
  if (hour < 12) return { kind: "morning" };
  if (hour >= 19) return { kind: "night" };

  if (weekday === "sunday") return { kind: "sunday_setup" };
  return { kind: "themed", weekday };
}

/**
 * Active-engagement day count: distinct calendar dates on which the user
 * completed at least a Morning or Night entry, not days since signup. A
 * user who goes quiet for a week doesn't lose their place, but doesn't
 * advance either. Drives the automatic 30/90-Day Review trigger (see
 * getPendingPeriodicReview) -- keep this the single source of that number
 * so the two never drift apart. Also now shown to the user directly as
 * "Day N" on the Rail (see docs/ARCHITECTURE.md "No day numbers" -- revised
 * to show it after all, alongside the this-week catch-up change below).
 */
export async function getActiveDayCount(userId: string): Promise<number> {
  // Wrapped in try/catch: createClient() throws synchronously if the
  // URL/key are missing or malformed (node_modules/@supabase/ssr/dist/main/
  // createServerClient.js) -- same gap already closed on the auth-critical
  // path (lib/auth/dal.ts, proxy.ts, lib/actions/auth.ts). This function is
  // in the call chain of /home, the universal post-login/post-onboarding
  // landing page, so a throw here took down that page for everyone.
  // Degrading to 0 (a brand-new user's actual count) is a safe fallback --
  // it never advances a real streak, just under-counts on a transient
  // failure.
  try {
    const supabase = await createClient("private");

    // Paged (finding E6/E7): one row per day per user, so after ~2.7 years of
    // daily use these cross the 1000-row cap and an un-paged read would silently
    // drop most of the member's history -- undercounting "Days in" and the review
    // trigger. Ordered by the PK, matching gatherEngagement's paging of the same
    // tables (lib/gamification/todayStats.ts), so the two counts can't diverge.
    const [mornings, nights] = await Promise.all([
      fetchAllRows<{ entry_date: string }>((from, to) =>
        supabase
          .from("morning_entries")
          .select("entry_date")
          .eq("user_id", userId)
          .not("completed_at", "is", null)
          .order("id", { ascending: true })
          .range(from, to)
      ),
      fetchAllRows<{ entry_date: string }>((from, to) =>
        supabase
          .from("night_entries")
          .select("entry_date")
          .eq("user_id", userId)
          .not("completed_at", "is", null)
          .order("id", { ascending: true })
          .range(from, to)
      ),
    ]);

    const days = new Set<string>();
    for (const row of mornings) days.add(row.entry_date);
    for (const row of nights) days.add(row.entry_date);

    return days.size;
  } catch {
    return 0;
  }
}

/**
 * Which of this real week's Mon-Fri themed check-ins already have a
 * `completed_at` -- the single query behind both the Rail's weekly tracker
 * (every weekday, done or not) and getOutstandingWeekdaysThisWeek below
 * (done vs. still-open), so a page needing both doesn't query twice.
 */
export async function getThemedCheckinCompletionThisWeek(
  userId: string,
  now: Date,
  timeZone: TimeZone
): Promise<Set<Weekday>> {
  // See getActiveDayCount's comment above -- same guard, same reasoning.
  // Degrading to an empty set just shows nothing as done yet this week,
  // which is always a safe (if pessimistic) fallback.
  try {
    const supabase = await createClient("private");

    const { data } = await supabase
      .from("themed_checkins")
      .select("weekday, completed_at")
      .eq("user_id", userId)
      .eq("week_start_date", getMondayOfWeek(now, timeZone));

    return new Set((data ?? []).filter((row) => row.completed_at).map((row) => row.weekday as Weekday));
  } catch {
    return new Set();
  }
}

/**
 * This real week's Mon-Fri themed check-ins that have opened
 * (`catchUpEligibleWeekdays`) but have no `completed_at` yet -- what the
 * Rail offers as optional, non-blocking catch-up (see docs/ARCHITECTURE.md
 * "Daily core loop" -- revised from the original no-backfill design).
 * Ordered Monday-first. Today's own weekday is included if not yet done,
 * same as every earlier day this week -- callers that already show today's
 * phase as the hero card should filter it out to avoid listing it twice.
 */
export async function getOutstandingWeekdaysThisWeek(
  userId: string,
  now: Date,
  timeZone: TimeZone
): Promise<Weekday[]> {
  const eligible = catchUpEligibleWeekdays(now, timeZone);
  const completed = await getThemedCheckinCompletionThisWeek(userId, now, timeZone);
  return eligible.filter((weekday) => !completed.has(weekday));
}
