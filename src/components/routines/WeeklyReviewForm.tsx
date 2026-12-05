"use client";

import Link from "next/link";
import { useActionState } from "react";
import { submitWeeklyReview } from "@/lib/actions/weeklyReview";
import { initialRoutineState } from "@/lib/actions/routineState";
import type { WeeklyReviewInitial } from "@/lib/routines/checkinPrefill";

const FIELDS: { key: keyof WeeklyReviewInitial; label: string }[] = [
  { key: "habitsServedWell", label: "What habits served me well this week?" },
  { key: "challengesHelpedGrow", label: "What challenges helped me grow?" },
  { key: "lessonsLearned", label: "What lessons did I learn this week?" },
  { key: "challengesOvercome", label: "What challenges did I overcome, and what did they teach me?" },
  { key: "feelsBetterFromHabits", label: "Do I feel better from sticking to my positive habits?" },
  { key: "oneThingToImprove", label: "What's one thing I can improve on that will help me move forward?" },
  { key: "habitsToDoubleDown", label: "Which habits am I going to double down on to continue the momentum?" },
];

const EMPTY: WeeklyReviewInitial = {
  habitsServedWell: "",
  challengesHelpedGrow: "",
  lessonsLearned: "",
  challengesOvercome: "",
  feelsBetterFromHabits: "",
  oneThingToImprove: "",
  habitsToDoubleDown: "",
};

// `initial` pre-fills this week's already-saved review so a second, partial
// submit can't wipe the first (finding E2). Defaults to empty for a fresh week.
export function WeeklyReviewForm({ initial = EMPTY }: { initial?: WeeklyReviewInitial }) {
  const [state, formAction, isPending] = useActionState(submitWeeklyReview, initialRoutineState);

  if (state.status === "success") {
    return (
      <div className="space-y-4 text-center">
        <h1 className="text-2xl font-extrabold tracking-tight">Weekly Review saved.</h1>
        <p className="text-muted">Reflect, learn, and reset for the week ahead.</p>
        <Link href="/home" className="inline-flex pointer-coarse:min-h-10 items-center text-sm font-semibold text-brand-accent-deep underline">
          Back to Today →
        </Link>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-6">
      <header className="text-center">
        <h1 className="text-2xl font-extrabold tracking-tight">Weekly Review</h1>
        <p className="text-muted">Reflect, learn, and reset for the week ahead.</p>
      </header>

      {FIELDS.map((field) => (
        <label key={field.key} className="block text-sm">
          <span className="font-medium">{field.label}</span>
          <textarea
            name={field.key}
            rows={2}
            defaultValue={initial[field.key]}
            className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2"
          />
        </label>
      ))}

      {state.status === "error" && <p className="text-sm text-brand-accent-deep">{state.message}</p>}

      <button
        type="submit"
        disabled={isPending}
        className="w-full bg-brand-accent px-4 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:opacity-50"
      >
        {isPending ? "Saving…" : "Save Weekly Review"}
      </button>
    </form>
  );
}
