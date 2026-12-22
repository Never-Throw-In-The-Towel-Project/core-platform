-- ============================================================================
-- Set Up Sunday becomes a day's journal, like Momentum Monday .. Feel Good
-- Friday.
-- ============================================================================
-- Set Up Sunday was originally two fixed text columns (prep_notes, intention)
-- that didn't match Anthony's printed journal page. The page is now:
--
--   * "What can I plan or prepare to set up a good start to Monday?"
--   * "Is there one task I can do which will make Monday feel easier?"
--   * "Now, relax and enjoy your Sunday."   (a statement, not a prompt)
--   * Notes
--
-- The prompts move to the same config-driven, jsonb-keyed-by-prompt shape as
-- private.themed_checkins (see src/lib/routines/checkinConfig.ts,
-- SUNDAY_SETUP_CONFIG), so their wording can evolve without another schema
-- migration.
--
-- Sunday deliberately stays in its OWN table rather than joining
-- themed_checkins: themed_checkins feeds the company participation aggregate
-- (api/jobs/aggregate-participation -> HR dashboard), and Set Up Sunday has
-- never been part of what an employer sees. Keeping the table separate keeps
-- that reporting boundary exactly where it was.
--
-- Purely additive. prep_notes / intention are KEPT (no data is dropped) and
-- simply no longer written by the app. Any row that has legacy text is
-- backfilled into answers.notes so the member still sees it in their Notes
-- the next time they open Set Up Sunday. RLS ("own sunday setups only"),
-- grants and the account export (select *) all carry over unchanged.
-- ============================================================================

alter table private.sunday_setups
  add column answers jsonb not null default '{}';

comment on column private.sunday_setups.answers is
  'Set Up Sunday journal answers keyed by prompt (plan_prep, monday_task, notes). See SUNDAY_SETUP_CONFIG in src/lib/routines/checkinConfig.ts.';
comment on column private.sunday_setups.prep_notes is
  'LEGACY (pre-journal Set Up Sunday). No longer written; backfilled into answers.notes.';
comment on column private.sunday_setups.intention is
  'LEGACY (pre-journal Set Up Sunday). No longer written; backfilled into answers.notes.';

-- Backfill: fold any legacy text into answers.notes, only where answers is
-- still empty (idempotent -- re-running changes nothing).
update private.sunday_setups
set answers = jsonb_build_object(
  'notes',
  concat_ws(
    E'\n\n',
    nullif(btrim(prep_notes), ''),
    case
      when nullif(btrim(intention), '') is not null
        then 'Intention for the week: ' || btrim(intention)
    end
  )
)
where answers = '{}'::jsonb
  and (nullif(btrim(prep_notes), '') is not null or nullif(btrim(intention), '') is not null);
