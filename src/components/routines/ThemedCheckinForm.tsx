"use client";

import { useActionState } from "react";
import { submitThemedCheckin } from "@/lib/actions/themedCheckin";
import { initialRoutineState } from "@/lib/actions/routineState";
import type { ThemedInitial } from "@/lib/routines/checkinPrefill";
import { RoutineComplete } from "./RoutineComplete";
import { CHECKIN_CONFIG, FRIDAY_GOAL_OPTIONS, type TextCheckinWeekday } from "@/lib/routines/checkinConfig";

const SCALE_1_TO_10 = Array.from({ length: 10 }, (_, i) => i + 1);

const EMPTY: ThemedInitial = { answers: {}, goals: [] };

type Props = {
  weekday: TextCheckinWeekday;
  /** Friday only: this week's Monday goals, read back to close the loop. */
  mondayGoals?: string[];
  /** Thursday only: this week's rotating quote. */
  quote?: { quote_text: string; author: string | null } | null;
  /** Tuesday only: this month's podcast episode, surfaced on the first Tuesday. */
  podcastEpisode?: { title: string; embed_url: string } | null;
  /**
   * This weekday's already-saved answers + Monday goals, pre-filled so a second,
   * partial submit can't wipe the first (finding E2). Empty for a fresh check-in.
   */
  initial?: ThemedInitial;
};

export function ThemedCheckinForm({ weekday, mondayGoals, quote, podcastEpisode, initial = EMPTY }: Props) {
  const [state, formAction, isPending] = useActionState(submitThemedCheckin, initialRoutineState);
  const config = CHECKIN_CONFIG[weekday];

  if (state.status === "success") {
    return <RoutineComplete title={`${config.title} complete.`} />;
  }

  return (
    <form action={formAction} className="space-y-6">
      <input type="hidden" name="weekday" value={weekday} />
      <header>
        <h1 className="text-2xl font-extrabold tracking-tight">{config.title}</h1>
        <p className="text-muted">{config.subtitle}</p>
      </header>

      {quote && (
        <blockquote className="border border-rule-hairline p-4 text-sm italic">
          &ldquo;{quote.quote_text}&rdquo;
          {quote.author && <footer className="mt-1 not-italic text-muted">— {quote.author}</footer>}
        </blockquote>
      )}

      {podcastEpisode && (
        <div className="border border-rule-hairline p-4 text-sm">
          <p className="font-medium">🎙️ This month&apos;s podcast episode</p>
          <p className="mt-1">{podcastEpisode.title}</p>
          <a href={podcastEpisode.embed_url} className="inline-flex min-h-10 items-center underline text-muted lg:mt-2 lg:min-h-0">
            Listen now
          </a>
        </div>
      )}

      {weekday === "monday" && (
        <fieldset className="space-y-2 text-sm">
          <legend className="mb-1 font-medium">What are my 3 main goals this week?</legend>
          {[1, 2, 3].map((n) => (
            <input
              key={n}
              name={`goal${n}`}
              type="text"
              placeholder={`Goal ${n}`}
              defaultValue={initial.goals[n - 1] ?? ""}
              className="w-full border border-rule-border bg-transparent px-3 py-2"
            />
          ))}
        </fieldset>
      )}

      {/* Per Anthony's guidance: if Monday was skipped that week, Friday
          just skips the goal check entirely -- no empty question, no
          penalty for dipping in and out. */}
      {weekday === "friday" && mondayGoals && mondayGoals.length > 0 && (
        <fieldset className="space-y-2 text-sm">
          <legend className="mb-1 font-medium">Did you achieve your goals from Monday?</legend>
          <ul className="list-inside list-disc border border-rule-hairline p-3 text-muted">
            {mondayGoals.map((goal, i) => (
              <li key={i}>{goal}</li>
            ))}
          </ul>
          {FRIDAY_GOAL_OPTIONS.map((option) => (
            <label key={option.value} className="flex pointer-coarse:min-h-11 items-center gap-2">
              <input
                type="radio"
                name="achieved_monday_goals"
                value={option.value}
                defaultChecked={initial.answers.achieved_monday_goals === option.value}
                required
              />
              {option.label}
            </label>
          ))}
        </fieldset>
      )}

      {config.fields.map((field) =>
        field.type === "scale" ? (
          <fieldset key={field.key} className="text-sm">
            <legend className="mb-2 font-medium">{field.label}</legend>
            <div className="grid grid-cols-5 gap-2 sm:flex sm:flex-wrap">
              {SCALE_1_TO_10.map((n) => (
                <label key={n}>
                  <input
                    type="radio"
                    name={field.key}
                    value={n}
                    defaultChecked={initial.answers[field.key] === String(n)}
                    className="peer sr-only"
                  />
                  <span className="flex h-11 w-full cursor-pointer items-center justify-center border border-rule-border text-sm sm:w-11 lg:h-9 lg:w-9 peer-checked:bg-brand-accent peer-checked:text-brand-accent-foreground">
                    {n}
                  </span>
                </label>
              ))}
            </div>
            <p className="mt-1 text-xs text-muted">Private to you. Never shared or reported.</p>
          </fieldset>
        ) : (
          <label key={field.key} className="block text-sm">
            <span className="font-medium">{field.label}</span>
            {field.type === "textarea" ? (
              <textarea
                name={field.key}
                rows={2}
                defaultValue={initial.answers[field.key] ?? ""}
                className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2"
              />
            ) : (
              <input
                name={field.key}
                type="text"
                defaultValue={initial.answers[field.key] ?? ""}
                className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2"
              />
            )}
          </label>
        )
      )}

      {state.status === "error" && <p className="text-sm text-brand-accent-deep">{state.message}</p>}

      <button
        type="submit"
        disabled={isPending}
        className="w-full bg-brand-accent px-4 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:opacity-50"
      >
        {isPending ? "Saving…" : `Complete ${config.title}`}
      </button>
    </form>
  );
}
