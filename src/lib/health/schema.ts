// Schema-readiness for the `/api/health` detail report. PURE (no DB, no
// "server-only") so it's unit-testable; the actual table probe is injected by
// the route (which owns the Supabase client). Mirrors the progress.ts /
// queries.ts split.
//
// The gap this closes: a migration merged to the repo is NOT applied to a remote
// database until someone runs `supabase db push` (CI only dry-runs migrations;
// see docs/POST_MERGE_PROD_CHECKLIST.md). When that step is missed, code ships
// expecting tables that don't exist and writes fail at runtime with no operator
// signal -- exactly how the Clean Streak "Couldn't start that" bug reached prod.
// This probes a small set of SENTINEL tables from the most recent migrations; a
// missing one means that migration hasn't been applied here.
//
// KEEP IN SYNC: when a migration adds a feature's core table, add its newest
// table below (same discipline as GROUP_DEFS ↔ .env.example). Old, long-applied
// tables don't need an entry -- only recent ones at risk of being un-pushed.
// A migration that only ADDS A COLUMN the app writes to sets `column`: the
// probe then selects that column, which errors when it doesn't exist yet.

export const SCHEMA_SENTINELS: {
  schema: "public" | "private";
  table: string;
  column?: string;
  migration: string;
}[] = [
  { schema: "private", table: "habit_challenges", migration: "20260826000000_habit_clean_streak" },
  { schema: "private", table: "habit_check_ins", migration: "20260826000000_habit_clean_streak" },
  // Signup writes profiles.phone and guest booking writes guest_phone: if this
  // migration isn't pushed, both fail at runtime.
  { schema: "public", table: "profiles", column: "phone", migration: "20261129150000_member_phone_numbers" },
  { schema: "public", table: "event_bookings", column: "guest_phone", migration: "20261129150000_member_phone_numbers" },
  // Set Up Sunday writes (and Today / Momentum Monday read) answers: if this
  // migration isn't pushed, saving Set Up Sunday fails at runtime.
  { schema: "private", table: "sunday_setups", column: "answers", migration: "20261207100000_sunday_setup_journal" },
  // The auth Send Email hook's replay guard: if this migration isn't pushed the
  // hook fails open (still sends, logs auth_hook_replay_guard_unavailable).
  { schema: "private", table: "auth_hook_webhook_ids", migration: "20261222180000_auth_hook_replay_guard" },
  // Auth form rate limits: if this migration isn't pushed, the forms fail open
  // (still work, log auth_rate_limit_unavailable).
  { schema: "private", table: "auth_rate_limits", migration: "20261222200000_auth_rate_limits" },
  // Ask for Support attach/hourly-cap (M4): if this migration isn't pushed, the
  // action falls back to a plain insert (no attach, no cap) -- still safe, but
  // the protection is off until it's applied.
  { schema: "private", table: "support_alert_log", migration: "20261222000000_security_wave4_pr6" },
  { schema: "private", table: "support_requests", column: "repeat_count", migration: "20261222000000_security_wave4_pr6" },
];

export type SchemaSentinel = (typeof SCHEMA_SENTINELS)[number];

export type SchemaReadiness = {
  /** True when every sentinel table exists in this database. */
  ok: boolean;
  /** Sentinels whose table is absent -> the migration hasn't been applied here. */
  missing: SchemaSentinel[];
};

/** Pure shaping: partition the sentinels by an existence flag. */
export function summarizeSchema(sentinels: SchemaSentinel[], exists: boolean[]): SchemaReadiness {
  const missing = sentinels.filter((_, i) => !exists[i]);
  return { ok: missing.length === 0, missing };
}

/** Probe every sentinel with the caller-supplied `exists` check and summarise.
 *  The probe is injected (the route provides one backed by the Supabase client)
 *  so this module stays free of server-only imports and is unit-testable. */
export async function checkSchemaReadiness(
  probe: (s: SchemaSentinel) => Promise<boolean>
): Promise<SchemaReadiness> {
  const exists = await Promise.all(SCHEMA_SENTINELS.map(probe));
  return summarizeSchema(SCHEMA_SENTINELS, exists);
}
