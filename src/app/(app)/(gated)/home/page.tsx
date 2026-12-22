import Link from "next/link";
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import { resolveHomePhase, getThemedCheckinCompletionThisWeek } from "@/lib/routines/dayState";
import { getPendingPeriodicReview } from "@/lib/routines/periodicReview";
import { getTodayStats } from "@/lib/gamification/todayStats";
import {
  catchUpEligibleWeekdays,
  getIsoWeekNumber,
  getMondayOfWeek,
  getNextMonday,
  todayISODate,
  weekdayNameOrWeekend,
} from "@/lib/routines/dates";
import {
  CHECKIN_CONFIG,
  SUNDAY_SETUP_CONFIG,
  type PromptField,
  type TextCheckinWeekday,
} from "@/lib/routines/checkinConfig";
import type { Weekday } from "@/types/database";
import { ProgressBand } from "@/components/today/ProgressBand";
import { CheckinCard } from "@/components/today/CheckinCard";
import { RoutineCard } from "@/components/today/RoutineCard";
import { CompanySlot } from "@/components/today/CompanySlot";
import { WeekStrip } from "@/components/today/WeekStrip";
import { BadgeSync } from "@/components/today/BadgeSync";
import { AskForSupport } from "@/components/AskForSupport";
import { resolveHelplineNumber } from "@/lib/support/helpline";
import { DayCarousel } from "@/components/content/DayCarousel";
import { getDayContent } from "@/lib/content/queries";
import { rotateForWeek, isoWeekdayFromName, DAY_LABEL } from "@/lib/content/rotation";
import { listChallengesWithProgress } from "@/lib/challenges/queries";
import { NoticeBoard } from "@/components/notices/NoticeBoard";
import { listActiveNotices, type NoticeView } from "@/lib/notices/queries";
import { CleanStreakEntryCard } from "@/components/habits/CleanStreakEntryCard";
import { getMyHabitEntrySummary, type HabitEntrySummary } from "@/lib/habits/queries";
import { StandFundamentals } from "@/components/today/StandFundamentals";
import { getMyStandEntry } from "@/lib/routines/stand";
import { toStandState, type StandState } from "@/lib/routines/standConfig";
import { MyRoutines } from "@/components/today/MyRoutines";
import { getTodaysRoutines, type TodayRoutine } from "@/lib/routines/userRoutines";
import { WelcomeVideoModal } from "@/components/welcome/WelcomeVideoModal";
import type { ContentItem, ChallengeWithProgress } from "@/types/database";
import { requireFullAccess } from "@/lib/billing/entitlement";

const THEMED_TITLES: Record<Weekday, { title: string; subtitle: string }> = {
  ...CHECKIN_CONFIG,
  wednesday: { title: "Workout Wednesday", subtitle: "Move the body" },
};

const WEEKDAY_LABEL: Record<Weekday, string> = {
  monday: "Monday",
  tuesday: "Tuesday",
  wednesday: "Wednesday",
  thursday: "Thursday",
  friday: "Friday",
};

const REVIEW_ROUTES = {
  "30_day": "/reviews/30-day",
  "60_day": "/reviews/60-day",
  "90_day": "/reviews/90-day",
} as const;

function formatHM(time: string | null): string {
  if (!time) return "";
  return time.slice(0, 5);
}

function formatClock(timestamp: string | null, timeZone: string): string {
  if (!timestamp) return "";
  return new Date(timestamp).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone,
  });
}

/** Count how many of a journal's prompts already have a non-empty answer. */
function countAnswered(fields: PromptField[], answers: Record<string, unknown> | null): number {
  if (!answers) return 0;
  return fields.filter((field) => {
    const value = answers[field.key];
    return typeof value === "string" && value.trim().length > 0;
  }).length;
}

// The redesigned "Today": an ink progress band (ring, rank, streak/wins/badges,
// story rail) over a two-column body -- the phase-appropriate hero card, the
// day's routine status, the company slot, and a right rail (week strip, badges,
// wins board, review progress). Every gamification number is derived from the
// user's own engagement; nothing private is ever shown to anyone but them.
export default async function HomePage() {
  // Re-check on every navigation, not just in the shared layout (security recon L6).
  await requireFullAccess();
  const profile = await getProfile();
  const now = new Date();
  const timeZone = profile.timezone;

  const stats = await getTodayStats(profile.id, now, timeZone);

  // The 30/60/90-Day Review takes over the home screen as a full-screen moment
  // until completed (see the brief) -- checked before rendering the Rail.
  const pendingReview = await getPendingPeriodicReview(profile.id, stats.activeDayCount);
  if (pendingReview) {
    redirect(REVIEW_ROUTES[pendingReview]);
  }

  const phase = resolveHomePhase(now, timeZone);
  const todayWeekday = weekdayNameOrWeekend(now, timeZone);
  const isoWeek = getIsoWeekNumber(now, timeZone);
  const isoWeekday = isoWeekdayFromName(todayWeekday);
  const dayLabel = DAY_LABEL[isoWeekday];
  const isWeekday = todayWeekday !== "saturday" && todayWeekday !== "sunday";
  const isSunday = todayWeekday === "sunday";
  const weeklyReviewOpen =
    todayWeekday === "friday" || todayWeekday === "saturday" || todayWeekday === "sunday";
  const mondayStart = getMondayOfWeek(now, timeZone);

  // Per-day routine + check-in status for the hero, routine rows and answered
  // count. Wrapped in try/catch: createClient() throws synchronously on a
  // missing/malformed URL/key -- /home is the universal landing page, so we
  // degrade to a safe "nothing done yet" rather than crashing it (same pattern
  // as lib/routines/*).
  let morningDone = false;
  let nightDone = false;
  let morningTime = "";
  let nightTime = "";
  let sleepScore: number | null = null;
  let dayRating: number | null = null;
  let answeredToday = 0;
  let companyName = "NTITT";
  let companyMessage: string | null = null;
  let companySkin = "#ec3013";
  let dayItems: ContentItem[] = [];
  let myChallenges: ChallengeWithProgress[] = [];
  let notices: NoticeView[] = [];
  let habitSummary: HabitEntrySummary = { hasAny: false, active: null };
  let standState: StandState = toStandState(null);
  let weeklyReviewDone = false;
  let sundaySetupDone = false;
  let myRoutines: TodayRoutine[] = [];

  try {
    const privateClient = await createClient("private");
    const publicClient = await createClient();
    const todayISO = todayISODate(now, timeZone);

    // Every per-request read for /home fires in ONE wave. The four routine /
    // check-in / company lookups don't depend on the content-OS reads (today's
    // day-tagged carousel, the member's challenge progress, the Notice Board,
    // and their own Clean Streak + STAND), so there's no reason to await them in
    // two sequential rounds -- both are plain reads (RLS scopes the spine by
    // channel and participation to the caller), folded into this same guarded
    // block so /home still degrades to "nothing yet" if Supabase is unreachable
    // rather than crashing the universal landing page.
    const [
      { data: morningEntry },
      { data: nightEntry },
      { data: todayCheckin },
      { data: weeklyReviewRow },
      { data: sundaySetupRow },
      { data: company },
      dayItemsResult,
      myChallengesResult,
      noticesResult,
      habitSummaryResult,
      standEntryResult,
      myRoutinesResult,
    ] = await Promise.all([
      privateClient
        .from("morning_entries")
        .select("completed_at, sleep_score")
        .eq("user_id", profile.id)
        .eq("entry_date", todayISO)
        .maybeSingle(),
      privateClient
        .from("night_entries")
        .select("completed_at, day_rating")
        .eq("user_id", profile.id)
        .eq("entry_date", todayISO)
        .maybeSingle(),
      isWeekday && todayWeekday !== "wednesday"
        ? privateClient
            .from("themed_checkins")
            .select("answers")
            .eq("user_id", profile.id)
            .eq("week_start_date", mondayStart)
            .eq("weekday", todayWeekday)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      // This week's Weekly Review completion -- anchors Saturday's hero and
      // lights the Saturday cell in the week strip. Only read Fri-Sun, when the
      // review can exist (the server gate blocks it earlier anyway).
      weeklyReviewOpen
        ? privateClient
            .from("weekly_reviews")
            .select("completed_at")
            .eq("user_id", profile.id)
            .eq("week_start_date", mondayStart)
            .maybeSingle()
        : Promise.resolve({ data: null }),
      // This Sunday's Set Up Sunday (keyed on the Monday it prepares for) --
      // drives Sunday's hero/row, its answered count and the Sunday cell in the
      // week strip. Only read on a Sunday, the one day it can be written.
      isSunday
        ? privateClient
            .from("sunday_setups")
            .select("answers, completed_at")
            .eq("user_id", profile.id)
            .eq("week_start_date", getNextMonday(now, timeZone))
            .maybeSingle()
        : Promise.resolve({ data: null }),
      publicClient
        .from("companies")
        .select("name, welcome_copy, primary_color")
        .eq("id", profile.company_id)
        .maybeSingle(),
      getDayContent(publicClient, isoWeekday),
      listChallengesWithProgress(publicClient, privateClient, profile.id),
      // The Notice Board: ad-hoc promo cards Anthony schedules for today (RLS
      // gates them to published; the query filters by the date window + weekday).
      listActiveNotices(publicClient, { isoWeekday, todayIso: todayISO }),
      // The member's own Clean Streak (private, own-rows only) for the rail card.
      getMyHabitEntrySummary(privateClient, profile.id, todayISO),
      // The member's own STAND fundamentals for today (private, own-rows only).
      getMyStandEntry(privateClient, profile.id, todayISO),
      // The member's own routines that run today (private, own-rows only).
      getTodaysRoutines(privateClient, profile.id, isoWeekday, todayISO),
    ]);

    morningDone = Boolean(morningEntry?.completed_at);
    nightDone = Boolean(nightEntry?.completed_at);
    morningTime = formatClock(morningEntry?.completed_at ?? null, timeZone);
    nightTime = formatClock(nightEntry?.completed_at ?? null, timeZone);
    sleepScore = (morningEntry?.sleep_score as number | null) ?? null;
    dayRating = (nightEntry?.day_rating as number | null) ?? null;
    if (isWeekday && todayWeekday !== "wednesday") {
      answeredToday = countAnswered(
        CHECKIN_CONFIG[todayWeekday as TextCheckinWeekday].fields,
        (todayCheckin?.answers as Record<string, unknown> | null) ?? null
      );
    }
    if (isSunday) {
      // The two journal prompts (Notes is free-form, not counted -- same as
      // the "N of 6 answered" line only counting the Mon-Fri prompts).
      answeredToday = countAnswered(
        SUNDAY_SETUP_CONFIG.fields,
        (sundaySetupRow?.answers as Record<string, unknown> | null) ?? null
      );
      sundaySetupDone = Boolean(sundaySetupRow?.completed_at);
    }
    companyName = company?.name ?? "NTITT";
    companyMessage = (company?.welcome_copy as string | null) ?? null;
    companySkin = (company?.primary_color as string | null) ?? "#ec3013";

    dayItems = dayItemsResult;
    myChallenges = myChallengesResult;
    notices = noticesResult;
    habitSummary = habitSummaryResult;
    standState = toStandState(standEntryResult);
    weeklyReviewDone = Boolean(weeklyReviewRow?.completed_at);
    myRoutines = myRoutinesResult;
  } catch {
    // safe defaults above
  }

  const completedWeekdays = await getThemedCheckinCompletionThisWeek(profile.id, now, timeZone);
  // Catch-up = this week's eligible weekdays that aren't done yet, minus today
  // (already the hero). Derived from the set we just fetched, not a second
  // getOutstandingWeekdaysThisWeek() call -- that helper re-runs the identical
  // themed_checkins query we already have the answer for.
  const catchUp = isWeekday
    ? catchUpEligibleWeekdays(now, timeZone).filter((w) => !completedWeekdays.has(w) && w !== todayWeekday)
    : [];

  // Rotate today's bank so a different pick leads each ISO week (the same helper
  // the Library carousel uses), and pull the member's not-yet-finished
  // challenges to the front so the rail nudges "keep going", capped at three.
  const rotatedDay = rotateForWeek(dayItems, isoWeek);
  const activeChallenges = myChallenges
    .filter((c) => c.enrolled)
    .sort((a, b) => Number(a.completed_days >= a.length_days) - Number(b.completed_days >= b.length_days))
    .slice(0, 3);
  const hasPublishedChallenges = myChallenges.length > 0;

  const hero = buildHero({
    phase,
    morningDone,
    nightDone,
    answeredToday,
    weeklyReviewDone,
    sundaySetupDone,
  });

  // Which routine/check-in status rows to show below the hero: everything the
  // hero itself isn't. Ordered morning -> today's check-in -> night.
  const rows: RowSpec[] = [];
  if (phase.kind !== "morning") {
    rows.push({
      key: "morning",
      eyebrow: "Start your day",
      label: "Morning Routine",
      done: morningDone,
      href: "/morning-routine",
      meta: morningDone
        ? `Done${morningTime ? ` at ${morningTime}` : ""}${
            sleepScore != null ? ` · slept ${sleepScore}/10 · private to you` : ""
          }`
        : "The morning is the most programmable part of the day — win the morning, win the day!",
      trailing: morningDone ? "Edit" : formatHM(profile.morning_notification_time),
    });
  }
  if (isWeekday && phase.kind !== "themed") {
    const done = completedWeekdays.has(todayWeekday as Weekday);
    rows.push({
      key: "themed",
      eyebrow: "Today's check-in",
      label: THEMED_TITLES[todayWeekday as Weekday].title,
      done,
      href: "/checkin",
      meta: done ? "Done · win in the bank" : THEMED_TITLES[todayWeekday as Weekday].subtitle,
      trailing: done ? "Edit" : "12:00",
    });
  }
  if (isSunday && phase.kind !== "sunday_setup") {
    rows.push({
      key: "sunday_setup",
      eyebrow: "Today's check-in",
      label: SUNDAY_SETUP_CONFIG.title,
      done: sundaySetupDone,
      href: "/sunday-setup",
      meta: sundaySetupDone ? "Done · ready for Monday" : SUNDAY_SETUP_CONFIG.subtitle,
      trailing: sundaySetupDone ? "Edit" : formatHM(profile.sunday_notification_time),
    });
  }
  if (phase.kind !== "night") {
    rows.push({
      key: "night",
      eyebrow: "Wind down",
      label: "Night Routine",
      done: nightDone,
      href: "/night-routine",
      meta: nightDone
        ? `Done${nightTime ? ` at ${nightTime}` : ""}${
            dayRating != null ? ` · felt ${dayRating}/10 · private to you` : ""
          }`
        : "Opens at 21:00 · tomorrow is a new day",
      trailing: nightDone ? "Edit" : formatHM(profile.night_notification_time),
    });
  }

  const helplineNumber = resolveHelplineNumber();

  // Right-rail "Also this week": contextual nudges toward the week's other
  // loops (the design's compact list). Always ends with a Library entry so the
  // block is never empty on a plain weekday.
  const alsoThisWeek: { label: string; href: string }[] = [];
  // On Saturday the Weekly Review is already the hero, so it isn't repeated in
  // the rail; Fri/Sun still nudge toward it here.
  if (weeklyReviewOpen && phase.kind !== "weekly_review")
    alsoThisWeek.push({ label: "Weekly Review is open", href: "/weekly-review" });
  // Set Up Sunday isn't listed here: on Sunday it's the hero or a routine row
  // (like every other day's journal), and on any other day /sunday-setup
  // redirects straight back to Today, so a link to it would be a dead end.
  alsoThisWeek.push({ label: "Explore Training", href: "/content" });

  return (
    // The Today board is a dark "ink" surface (Anthony's design): the ink-scope
    // remaps the ground tokens so every card here renders on near-black, while
    // the same shared components stay light on their own pages (see globals.css).
    <main data-surface="ink" className="min-h-full bg-background text-foreground">
      {/* First-run "why NTITT" welcome video: a one-time modal for a new member
          (role gated to employees; shown while welcome_video_seen_at is null).
          Dismissing stamps the flag; revisitable any time from Settings. */}
      {profile.role === "employee" && !profile.welcome_video_seen_at && <WelcomeVideoModal />}

      <ProgressBand
        rank={stats.rank}
        streak={stats.streak}
        winsCount={stats.winsCount}
        badgesEarned={stats.badgesEarned}
        ringPct={stats.ringPct}
        daysToReview={stats.daysToReview}
        reviewLabel={stats.reviewLabel}
        reviewComplete={stats.reviewComplete}
        activeDayCount={stats.activeDayCount}
        isoWeek={isoWeek}
        weekDaysIn={isoWeekday}
        completedWeekdays={completedWeekdays}
        weeklyReviewDone={weeklyReviewDone}
        sundaySetupDone={sundaySetupDone}
        todayKey={todayWeekday}
      />

      <div className="mx-auto max-w-5xl px-5 py-6">
        {/* Persists any newly-earned badges on load and celebrates them once.
            The Day/Week eyebrow now lives in the ink band above. */}
        <BadgeSync />

        {/* grid-cols-1 at base so the single mobile column is a definite 1fr
            track (not an auto/max-content one that the big check-in title would
            widen past the viewport); the two-column layout kicks in at lg. */}
        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_320px]">
          {/* Main column */}
          <div className="space-y-6">
            <CheckinCard
              headerLabel={hero.headerLabel}
              title={hero.title}
              description={hero.description}
              ctaLabel={hero.ctaLabel}
              ctaHref={hero.ctaHref}
              answered={hero.answered}
              total={hero.total}
            />

            {/* Notice Board: an ad-hoc promo card (a Monday video, an image
                quote, a Christmas-Day message) Anthony schedules for today.
                Renders nothing when there's no active notice, so it never leaves
                a hole under the hero. */}
            <NoticeBoard notices={notices} />

            {rows.length > 0 && (
              <div className="space-y-4">
                {rows.map((row) => (
                  <RoutineCard
                    key={row.key}
                    eyebrow={row.eyebrow}
                    label={row.label}
                    meta={row.meta}
                    done={row.done}
                    href={row.href}
                    trailing={row.trailing || undefined}
                  />
                ))}
              </div>
            )}

            {catchUp.length > 0 && (
              <div>
                <p className="text-[11px] font-extrabold uppercase tracking-[0.14em] text-muted">
                  Also open this week
                </p>
                <div className="mt-2 space-y-2">
                  {catchUp.map((weekday) => (
                    <Link
                      key={weekday}
                      href={`/checkin?day=${weekday}`}
                      className="block border border-rule-hairline px-4 py-2 pointer-coarse:py-3 text-sm hover:bg-foreground/[0.03]"
                    >
                      <span className="font-semibold">{THEMED_TITLES[weekday].title}</span>{" "}
                      <span className="text-muted">— {WEEKDAY_LABEL[weekday]}</span>
                    </Link>
                  ))}
                </div>
              </div>
            )}

            {/* The content-OS made part of the daily loop: today's day-tagged,
                week-rotated picks. Renders nothing when the day's bank is empty
                (DayCarousel returns null), so it never leaves a hole. */}
            <DayCarousel dayLabel={dayLabel} items={rotatedDay} />

            <CompanySlot companyName={companyName} message={companyMessage} skinColor={companySkin} />
          </div>

          {/* Right rail (desktop) / stacked below (mobile) -- the design's
              action-first rail: this week at a glance, the active challenge,
              the always-available support entry point, and a compact "also
              this week" list. Badges, the wins board and the 30/90-day review
              milestones live on the Journey screen (and wins on Community), so
              they're not duplicated here. */}
          <aside className="space-y-6">
            <section>
              <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">The Week</h2>
              <div className="mt-2">
                <WeekStrip
                  completedWeekdays={completedWeekdays}
                  todayKey={todayWeekday}
                  weeklyReviewDone={weeklyReviewDone}
                  sundaySetupDone={sundaySetupDone}
                  onDark
                />
              </div>
            </section>

            {/* Active challenge: the member's own in-progress programme (private,
                own-rows-only, a pure completion count -- never an "expected
                day", so nothing reads as behind), or a gentle discover nudge.
                Hidden entirely when no challenges are published yet so it never
                links into an empty page. */}
            {activeChallenges.length > 0 ? (
              <section className="border-2 border-foreground p-5">
                <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">
                  Active challenge
                </h2>
                <div className="mt-3 space-y-5">
                  {activeChallenges.slice(0, 2).map((c) => {
                    const pct =
                      c.length_days > 0 ? Math.min(100, Math.round((c.completed_days / c.length_days) * 100)) : 0;
                    const complete = c.completed_days >= c.length_days && c.length_days > 0;
                    return (
                      <Link key={c.id} href={`/challenges/${c.id}`} className="block">
                        <p className="text-lg font-extrabold leading-tight tracking-tight break-words">{c.title}</p>
                        <div className="mt-2 flex items-center justify-between text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">
                          <span>{complete ? "Complete" : "In progress"}</span>
                          <span>
                            {c.completed_days} of {c.length_days} done
                          </span>
                        </div>
                        <div
                          className="mt-1.5 h-1.5 w-full bg-foreground/10"
                          role="progressbar"
                          aria-valuenow={c.completed_days}
                          aria-valuemin={0}
                          aria-valuemax={c.length_days}
                          aria-label={`${c.title}: ${c.completed_days} of ${c.length_days} days complete`}
                        >
                          <div className="h-full bg-brand-accent" style={{ width: `${pct}%` }} />
                        </div>
                      </Link>
                    );
                  })}
                </div>
                <Link
                  href="/challenges"
                  className="mt-1 -mb-3 inline-block py-3 text-xs font-extrabold uppercase tracking-wide text-brand-accent-deep"
                >
                  All challenges →
                </Link>
              </section>
            ) : hasPublishedChallenges ? (
              <section className="border-2 border-foreground p-5">
                <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">
                  Active challenge
                </h2>
                <p className="mt-3 text-lg font-extrabold leading-tight tracking-tight">Nothing running yet.</p>
                <p className="mt-1.5 text-sm text-muted">
                  Guided programmes run a few days at a time. Start one whenever you like.
                </p>
                <Link
                  href="/challenges"
                  className="mt-1 -mb-3 inline-block py-3 text-xs font-extrabold uppercase tracking-wide text-brand-accent-deep"
                >
                  Browse challenges →
                </Link>
              </section>
            ) : null}

            {/* Clean Streak: the member's own habit-quit challenge (private,
                own-rows only). Renders whether or not one is running -- the rail
                card is the discoverable entry point to /clean-streak, since it
                deliberately isn't a top-level nav tab. */}
            <CleanStreakEntryCard summary={habitSummary} />

            {/* Fundamentals Daily Checklist (Anthony's journal): five one-tap
                yes/no questions, right under the habit tracker. Private,
                own-rows only; nothing here is reported. */}
            <StandFundamentals initial={standState} />

            {/* My Routines: the member's own routines that run today, one-tap to
                tick off. Private, own-rows only; the card is the entry point to
                the /routines manage page. */}
            <MyRoutines routines={myRoutines} />

            {/* Support: the person-led "check in with me" flow, always present
                and never triggered by anything the member logs. A second entry
                point to the same dialog the header/inline bar opens. */}
            <section className="bg-brand-background p-5 text-brand-foreground">
              <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-brand-accent-light">
                Support
              </h2>
              <p className="mt-2 text-lg font-extrabold leading-tight tracking-tight">
                Support, whenever you need it.
              </p>
              <p className="mt-1.5 text-sm text-muted-on-ink">
                You choose when. Nothing here triggers it for you.
              </p>
              <div className="mt-4">
                <AskForSupport helplineNumber={helplineNumber} variant="block" label="Get support" />
              </div>
            </section>

            {/* Also this week: contextual nudges toward the week's other loops. */}
            {alsoThisWeek.length > 0 && (
              <section>
                <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">
                  Also this week
                </h2>
                <div className="mt-2 border-y border-rule-hairline">
                  {alsoThisWeek.map((item) => (
                    <Link
                      key={item.href}
                      href={item.href}
                      className="flex items-center justify-between border-b border-rule-hairline py-3 text-sm font-semibold last:border-b-0 hover:text-brand-accent-deep"
                    >
                      {item.label}
                      <span aria-hidden className="text-muted">→</span>
                    </Link>
                  ))}
                </div>
              </section>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}

interface RowSpec {
  key: string;
  eyebrow: string;
  label: string;
  meta: string;
  done: boolean;
  href: string;
  trailing: string;
}

interface HeroSpec {
  headerLabel: string;
  title: string;
  description: string;
  ctaLabel: string;
  ctaHref: string;
  answered?: number;
  total?: number;
}

/** Map the time-of-day phase to the focal hero card's content. */
function buildHero({
  phase,
  morningDone,
  nightDone,
  answeredToday,
  weeklyReviewDone,
  sundaySetupDone,
}: {
  phase: ReturnType<typeof resolveHomePhase>;
  morningDone: boolean;
  nightDone: boolean;
  answeredToday: number;
  weeklyReviewDone: boolean;
  sundaySetupDone: boolean;
}): HeroSpec {
  if (phase.kind === "morning") {
    return {
      headerLabel: "Morning Routine · 5 min",
      title: "Win the morning",
      description: "The morning is the most programmable part of the day — win the morning, win the day!",
      ctaLabel: morningDone ? "Review →" : "Start →",
      ctaHref: "/morning-routine",
    };
  }

  if (phase.kind === "night") {
    return {
      headerLabel: "Night Routine",
      title: "Close the day",
      description: "Tomorrow is a new day — rest up and go again.",
      ctaLabel: nightDone ? "Review →" : "Start →",
      ctaHref: "/night-routine",
    };
  }

  if (phase.kind === "themed") {
    const weekday = phase.weekday;
    if (weekday === "wednesday") {
      return {
        headerLabel: "Today's Check-in · Wednesday · Workout",
        title: "Workout Wednesday",
        description: "Move the body. Four rounds, four difficulty tiers.",
        ctaLabel: "Start →",
        ctaHref: "/checkin",
      };
    }
    const config = CHECKIN_CONFIG[weekday];
    const total = config.fields.length;
    return {
      headerLabel: `Today's Check-in · ${WEEKDAY_LABEL[weekday]} · 5 min`,
      title: config.title,
      description: `${config.subtitle}. ${total} prompts, five minutes.`,
      ctaLabel: answeredToday > 0 ? "Carry on →" : "Start →",
      ctaHref: "/checkin",
      answered: answeredToday,
      total,
    };
  }

  if (phase.kind === "weekly_review") {
    // Saturday: the week's reflection is the day's focus (opens Fri-Sun, but
    // anchored here). Same card whether or not it's done -- "Review" vs "Start".
    return {
      headerLabel: "Saturday · Weekly Review",
      title: "Review your week",
      description: "Look back on the week — the wins, the lessons, the habits that served you — and reset for the next one.",
      ctaLabel: weeklyReviewDone ? "Review →" : "Start →",
      ctaHref: "/weekly-review",
    };
  }

  // sunday_setup: Sunday's journal is the day's main card, exactly like a
  // Mon-Fri check-in (header, title, N-of-2 answered, Start / Carry on).
  const total = SUNDAY_SETUP_CONFIG.fields.length;
  return {
    headerLabel: "Today's Check-in · Sunday · 5 min",
    title: SUNDAY_SETUP_CONFIG.title,
    description: `${SUNDAY_SETUP_CONFIG.subtitle}. ${total} prompts, five minutes.`,
    ctaLabel: sundaySetupDone ? "Review →" : answeredToday > 0 ? "Carry on →" : "Start →",
    ctaHref: "/sunday-setup",
    answered: answeredToday,
    total,
  };
}
