"use client";

import { useActionState, useState } from "react";
import { submitMorningEntry } from "@/lib/actions/morning";
import { initialRoutineState } from "@/lib/actions/routineState";
import type { MorningInitial } from "@/lib/routines/checkinPrefill";
import { RoutineComplete } from "./RoutineComplete";

const SLEEP_SCALE = Array.from({ length: 10 }, (_, i) => i + 1);

const EMPTY: MorningInitial = {
  sleepScore: null,
  morningWalk: false,
  breathwork: false,
  coldDip: false,
  powerList: "",
  extraRoutines: "",
};

// `initial` pre-fills today's already-saved entry so a second, partial submit
// can't wipe the first (finding E2). Defaults to empty for a fresh day.
export function MorningRoutineForm({ initial = EMPTY }: { initial?: MorningInitial }) {
  const [state, formAction, isPending] = useActionState(submitMorningEntry, initialRoutineState);
  const [sleepScore, setSleepScore] = useState<number | null>(initial.sleepScore);

  if (state.status === "success") {
    return <RoutineComplete title="Morning sorted. Go win the day." />;
  }

  return (
    <form action={formAction} className="space-y-6">
      <header>
        <h1 className="text-2xl font-extrabold tracking-tight">☀️ Morning Routine</h1>
        <p className="text-muted">Win the morning, win the day.</p>
      </header>

      <p className="border border-rule-hairline p-4 text-sm">
        Stay off your phone for 30 minutes in the morning.
      </p>

      <fieldset>
        <legend className="mb-2 text-sm font-medium">How did I sleep?</legend>
        <div className="grid grid-cols-5 gap-2 sm:flex sm:flex-wrap">
          {SLEEP_SCALE.map((n) => (
            <label key={n}>
              <input
                type="radio"
                name="sleepScore"
                value={n}
                checked={sleepScore === n}
                onChange={() => setSleepScore(n)}
                className="peer sr-only"
                required
              />
              <span className="flex h-11 w-full cursor-pointer items-center justify-center border border-rule-border text-sm sm:w-11 lg:h-9 lg:w-9 peer-checked:bg-brand-accent peer-checked:text-brand-accent-foreground">
                {n}
              </span>
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted">Private to you. Never shared or reported.</p>
      </fieldset>

      <p className="border border-rule-hairline p-4 text-sm">
        Have a large glass of water BEFORE your morning coffee.
      </p>

      <fieldset className="space-y-2 text-sm">
        <legend className="mb-1 font-medium">Morning checklist</legend>
        {[
          { name: "morningWalk", label: "Morning walk", checked: initial.morningWalk },
          { name: "breathwork", label: "Breathwork", checked: initial.breathwork },
          { name: "coldDip", label: "Cold dip or shower", checked: initial.coldDip },
        ].map((item) => (
          <label key={item.name} className="flex pointer-coarse:min-h-11 items-center gap-2">
            <input type="checkbox" name={item.name} value="true" defaultChecked={item.checked} />
            {item.label}
          </label>
        ))}
      </fieldset>

      <label className="block text-sm">
        <span className="font-medium">Power List -- what are my priorities for today?</span>
        <textarea
          name="powerList"
          rows={4}
          defaultValue={initial.powerList}
          className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2"
        />
      </label>

      {/* The member's OWN self-directed routines for the day, outside the fixed
          checklist above (Anthony's ask). Available every morning; recapped in
          the Saturday Weekly Review. Kept subtle, like the Power List. */}
      <label className="block text-sm">
        <span className="font-medium">My own routines today</span>
        <span className="mt-0.5 block text-xs text-muted">
          Anything extra you&rsquo;ve decided to do today, outside the above. Private to you.
        </span>
        <textarea
          name="extraRoutines"
          rows={3}
          defaultValue={initial.extraRoutines}
          placeholder="e.g. 20 min run, no caffeine after midday, call a friend"
          className="mt-1.5 w-full border border-rule-border bg-transparent px-3 py-2"
        />
      </label>

      {state.status === "error" && <p className="text-sm text-brand-accent-deep">{state.message}</p>}

      <button
        type="submit"
        disabled={isPending}
        className="w-full bg-brand-accent px-4 py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:opacity-50"
      >
        {isPending ? "Saving…" : "Complete Morning Routine"}
      </button>
    </form>
  );
}
