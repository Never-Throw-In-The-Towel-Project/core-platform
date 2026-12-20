"use server";

import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { verifySession, getProfile } from "@/lib/auth/dal";
import { UPGRADE_REQUIRED_STATE, hasFullAccess } from "@/lib/billing/entitlement";
import { getNextMonday, weekdayNameOrWeekend } from "@/lib/routines/dates";
import { SUNDAY_SETUP_FIELDS } from "@/lib/routines/checkinConfig";
import { type RoutineActionState } from "./routineState";

// Same per-field contract as the Mon-Fri journals (submitThemedCheckin): every
// prompt is an optional string, capped, validated from the shared config so the
// prompts and their validation can't drift apart.
const SundaySetupSchema = z.object(
  Object.fromEntries(SUNDAY_SETUP_FIELDS.map((field) => [field.key, z.string().max(4000).optional()]))
);

export async function submitSundaySetup(
  _prevState: RoutineActionState,
  formData: FormData
): Promise<RoutineActionState> {
  const session = await verifySession();
  const profile = await getProfile();
  if (!(await hasFullAccess())) return UPGRADE_REQUIRED_STATE;
  const now = new Date();

  // Server derives "today" itself rather than trusting the client, same
  // pattern as the themed check-in lock -- Set Up Sunday only writes on an
  // actual Sunday in the member's own timezone.
  if (weekdayNameOrWeekend(now, profile.timezone) !== "sunday") {
    return { status: "error", message: "Set Up Sunday is only available on Sundays." };
  }

  const parsed = SundaySetupSchema.safeParse(
    Object.fromEntries(SUNDAY_SETUP_FIELDS.map((field) => [field.key, formData.get(field.key) || undefined]))
  );

  if (!parsed.success) {
    return { status: "error", message: "Please check the form and try again." };
  }

  // Only prompts with a value are written, same as the themed `answers` jsonb.
  // The form pre-fills every saved answer, so a re-save re-sends the true state.
  const answers: Record<string, string> = {};
  for (const field of SUNDAY_SETUP_FIELDS) {
    const value = parsed.data[field.key]?.trim();
    if (value) answers[field.key] = value;
  }

  // Wrapped in try/catch: createClient() throws synchronously if the
  // URL/key are missing or malformed -- same gap already closed elsewhere.
  try {
    const supabase = await createClient("private");

    // Keyed on the Monday this Sunday prepares for, so Momentum Monday can
    // read it back. The legacy prep_notes / intention columns are deliberately
    // not written (left untouched; see the 20261207100000 migration).
    const { error } = await supabase.from("sunday_setups").upsert(
      {
        user_id: session.userId,
        week_start_date: getNextMonday(now, profile.timezone),
        answers,
        completed_at: new Date().toISOString(),
      },
      { onConflict: "user_id,week_start_date" }
    );

    if (error) {
      return { status: "error", message: "Something went wrong saving this. Please try again." };
    }
  } catch {
    return { status: "error", message: "Something went wrong saving this. Please try again." };
  }

  return { status: "success" };
}
