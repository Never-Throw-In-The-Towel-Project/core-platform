"use client";

import { useActionState } from "react";
import { submitSundaySetup } from "@/lib/actions/sundaySetup";
import { initialRoutineState } from "@/lib/actions/routineState";
import type { SundaySetupInitial } from "@/lib/routines/checkinPrefill";
import { SUNDAY_SETUP_CONFIG } from "@/lib/routines/checkinConfig";
import { RoutineComplete } from "./RoutineComplete";
import { CheckinPrompts } from "./CheckinPrompts";

const EMPTY: SundaySetupInitial = { answers: {} };

/**
 * Set Up Sunday -- Anthony's journal page as a day's journal, laid out exactly
 * like Momentum Monday .. Feel Good Friday (same header, same CheckinPrompts
 * body, same submit + RoutineComplete), in the page's own order: the two
 * prompts, the "Now, relax and enjoy your Sunday." statement, then Notes.
 *
 * `initial` pre-fills this Sunday's already-saved answers so a second, partial
 * submit can't wipe the first (finding E2). Empty for a fresh week.
 */
export function SundaySetupForm({ initial = EMPTY }: { initial?: SundaySetupInitial }) {
  const [state, formAction, isPending] = useActionState(submitSundaySetup, initialRoutineState);
  const config = SUNDAY_SETUP_CONFIG;

  if (state.status === "success") {
    return <RoutineComplete title={`${config.title} complete.`} message={config.closingLine} />;
  }

  return (
    <form action={formAction} className="space-y-6">
      <header>
        <h1 className="text-2xl font-extrabold tracking-tight">{config.title}</h1>
        <p className="text-muted">{config.subtitle}</p>
      </header>

      <CheckinPrompts fields={config.fields} answers={initial.answers} />

      <p className="text-base font-extrabold italic">{config.closingLine}</p>

      <CheckinPrompts fields={[config.notesField]} answers={initial.answers} />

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
