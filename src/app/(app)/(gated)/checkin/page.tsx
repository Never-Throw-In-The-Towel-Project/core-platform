import Link from "next/link";
import { redirect } from "next/navigation";
import { getProfile } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";
import {
  catchUpEligibleWeekdays,
  getMondayOfWeek,
  isFirstWeekdayOfMonthInWeek,
  weekdayNameOrWeekend,
} from "@/lib/routines/dates";
import { getDailyQuote } from "@/lib/routines/workouts";
import { listWorkoutVideos } from "@/lib/content/queries";
import { ThemedCheckinForm, type SundayPlan } from "@/components/routines/ThemedCheckinForm";
import { WorkoutWednesdayForm } from "@/components/routines/WorkoutWednesdayForm";
import { toSundaySetupInitial, toThemedInitial, type ThemedInitial } from "@/lib/routines/checkinPrefill";
import type { TextCheckinWeekday } from "@/lib/routines/checkinConfig";
import type { ContentItem, Weekday, WorkoutSetting } from "@/types/database";
import { requireFullAccess } from "@/lib/billing/entitlement";

type PrivateClient = Awaited<ReturnType<typeof createClient>> | null;

// This weekday's own already-saved row (answers + Monday goals), mapped to the
// form's pre-fill values so a second, partial submit can't wipe the first
// (finding E2). Returns empty on any gap -- same degrade-to-blank contract as
// the rest of this loader.
async function loadThemedInitial(
  privateClient: PrivateClient,
  userId: string,
  weekStart: string,
  weekday: Weekday
): Promise<ThemedInitial> {
  if (!privateClient) return toThemedInitial(null);
  const { data } = await privateClient
    .from("themed_checkins")
    .select("answers, goals")
    .eq("user_id", userId)
    .eq("week_start_date", weekStart)
    .eq("weekday", weekday)
    .maybeSingle();
  return toThemedInitial(data);
}

// Momentum Monday reads back the Set Up Sunday written the day before (like
// Friday reads back Monday's goals). sunday_setups is keyed on the Monday it
// prepares for, so this week's Monday IS the key. Null on any gap -- Monday
// then just shows no card, never an error or an empty "you skipped Sunday".
async function loadSundayPlan(
  privateClient: PrivateClient,
  userId: string,
  weekStart: string
): Promise<SundayPlan | null> {
  if (!privateClient) return null;
  try {
    const { data } = await privateClient
      .from("sunday_setups")
      .select("answers")
      .eq("user_id", userId)
      .eq("week_start_date", weekStart)
      .maybeSingle();
    const { answers } = toSundaySetupInitial(data);
    const plan = { planPrep: answers.plan_prep ?? "", mondayTask: answers.monday_task ?? "" };
    return plan.planPrep || plan.mondayTask ? plan : null;
  } catch {
    return null;
  }
}

// The screen the Rail's hero card (today's own check-in) and its optional
// this-week catch-up list (see src/app/(app)/home/page.tsx) both open into.
// `day` selects which weekday's check-in to show -- defaults to today, but
// per docs/ARCHITECTURE.md "Daily core loop" (revised from the original
// no-backfill design) any weekday that's genuinely opened in the real
// current week is reachable, not just today. catchUpEligibleWeekdays is the
// single source of that validation, shared with the server action itself
// (src/lib/actions/themedCheckin.ts) -- a client can't request a future day
// or a different week by tampering with the query string any more than it
// could by tampering with the submitted form.
export default async function CheckinPage({
  searchParams,
}: {
  searchParams: Promise<{ day?: string }>;
}) {
  // Re-check on every navigation, not just in the shared layout (security recon L6).
  await requireFullAccess();
  const { day } = await searchParams;
  const profile = await getProfile();
  const now = new Date();
  const eligible = catchUpEligibleWeekdays(now, profile.timezone);
  const today = weekdayNameOrWeekend(now, profile.timezone);

  const weekday = (day && eligible.includes(day as Weekday) ? day : today) as Weekday | "saturday" | "sunday";

  if (weekday === "saturday" || weekday === "sunday") {
    redirect("/home");
  }

  // Wrapped in try/catch: createClient() throws synchronously if the
  // URL/key are missing or malformed -- same gap already closed elsewhere.
  // Falling back to null lets renderCheckin degrade to the form's own
  // empty-defaults state (no last-picked tier, no Monday goals to show)
  // rather than crashing this page.
  let privateClient: Awaited<ReturnType<typeof createClient>> | null = null;
  try {
    privateClient = await createClient("private");
  } catch {
    privateClient = null;
  }

  return (
    // Dark "ink" surface, matching the Today board (full-width wrapper carries
    // the scope + ground paint; the <main> stays the centered column).
    <div data-surface="ink" className="min-h-full bg-background text-foreground">
    <main className="mx-auto max-w-xl px-6 py-12">
      <Link href="/home" className="-mt-3 mb-3 inline-flex min-h-11 items-center text-sm text-muted hover:text-foreground">
        ← Today
      </Link>
      {await renderCheckin(weekday, profile.id, profile.timezone, now, privateClient)}
    </main>
    </div>
  );
}

async function renderCheckin(
  weekday: TextCheckinWeekday | "wednesday",
  userId: string,
  timezone: string,
  now: Date,
  privateClient: Awaited<ReturnType<typeof createClient>> | null
) {
  const weekStart = getMondayOfWeek(now, timezone);

  if (weekday === "wednesday") {
    const thisWeek = await loadThemedInitial(privateClient, userId, weekStart, "wednesday");

    // The chosen mode carries forward week to week: prefer this week's saved
    // pick, else the most recent Wednesday's.
    const { data: lastWednesday } = privateClient
      ? await privateClient
          .from("themed_checkins")
          .select("answers")
          .eq("user_id", userId)
          .eq("weekday", "wednesday")
          .order("week_start_date", { ascending: false })
          .limit(1)
          .maybeSingle()
      : { data: null };

    const defaultMode = (thisWeek.answers.mode ??
      (lastWednesday?.answers as { mode?: string } | null)?.mode ??
      null) as WorkoutSetting | null;

    // The two workout banks, drawn from the physical-fitness library (public
    // content, RLS-scoped to the caller). Degrade to empty on any failure --
    // the form then shows a friendly "nothing here yet" state per mode, never
    // the old hard "isn't loaded yet" dead end.
    let home: ContentItem[] = [];
    let gym: ContentItem[] = [];
    try {
      const publicClient = await createClient();
      [home, gym] = await Promise.all([
        listWorkoutVideos(publicClient, "home"),
        listWorkoutVideos(publicClient, "gym"),
      ]);
    } catch {
      /* leave both empty */
    }

    return (
      <WorkoutWednesdayForm home={home} gym={gym} defaultMode={defaultMode} initialAnswers={thisWeek.answers} />
    );
  }

  if (weekday === "thursday") {
    const quote = await getDailyQuote(now);
    const initial = await loadThemedInitial(privateClient, userId, weekStart, "thursday");
    return <ThemedCheckinForm weekday="thursday" quote={quote} initial={initial} />;
  }

  if (weekday === "friday") {
    const { data: mondayRow } = privateClient
      ? await privateClient
          .from("themed_checkins")
          .select("goals")
          .eq("user_id", userId)
          .eq("week_start_date", weekStart)
          .eq("weekday", "monday")
          .maybeSingle()
      : { data: null };

    const mondayGoals = (mondayRow?.goals as { goals?: string[] } | null)?.goals ?? [];
    const initial = await loadThemedInitial(privateClient, userId, weekStart, "friday");

    return <ThemedCheckinForm weekday="friday" mondayGoals={mondayGoals} initial={initial} />;
  }

  if (weekday === "tuesday") {
    let podcastEpisode = null;
    // Anchored to whether THIS WEEK's Tuesday is the first of the month, not
    // whether `now` happens to be that Tuesday -- so the monthly podcast
    // still surfaces when someone catches up on Tuesday's check-in later in
    // the same week (see isFirstWeekdayOfMonthInWeek).
    if (isFirstWeekdayOfMonthInWeek(now, timezone, "tuesday")) {
      try {
        const publicClient = await createClient();
        const { data } = await publicClient
          .from("podcast_episodes")
          .select("title, embed_url")
          .order("release_date", { ascending: false })
          .limit(1)
          .maybeSingle();
        podcastEpisode = data;
      } catch {
        podcastEpisode = null;
      }
    }

    const initial = await loadThemedInitial(privateClient, userId, weekStart, "tuesday");
    return <ThemedCheckinForm weekday="tuesday" podcastEpisode={podcastEpisode} initial={initial} />;
  }

  const [initial, sundayPlan] = await Promise.all([
    loadThemedInitial(privateClient, userId, weekStart, "monday"),
    loadSundayPlan(privateClient, userId, weekStart),
  ]);
  return <ThemedCheckinForm weekday="monday" initial={initial} sundayPlan={sundayPlan} />;
}
