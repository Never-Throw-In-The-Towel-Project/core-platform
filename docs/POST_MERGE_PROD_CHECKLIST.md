# Post-merge production checklist — "merged ≠ live"

Merging a PR and letting Vercel deploy ships the **code**, and the Supabase
GitHub integration applies any **new migrations** to the live database (§1). A
merge does **not** change Supabase **project** settings or set new **env vars**.
CI (`.github/workflows/ci.yml`) only *dry-runs* migrations against a throwaway
Postgres before merge. So a change can be green, merged, and deployed while still
broken in production because a manual step was missed — or because the
integration's deploy failed and nobody looked.

Run through this after merging any PR whose "Production steps after merge"
section is non-empty. Two real incidents this prevents:

- **Clean Streak "Couldn't start that."** The `habit_*` migration was merged but
  not `db push`-ed, so `private.habit_challenges` didn't exist in prod; reads
  degraded silently, writes failed.
- **Auth emails still "powered by Supabase."** The Send Email hook config in
  `supabase/config.toml` is **local-dev only**; the hook was never enabled on the
  hosted project, so GoTrue sent its own default emails.

---

## 1 · Database migrations

New files under `supabase/migrations/` are applied to production **automatically**
when the PR merges to `main`: the Supabase GitHub integration ("Deploy to
production") runs on the merge commit and reports as the **Supabase Preview**
check. It applies only migrations production hasn't recorded yet, in filename
order. It does **not** push `config.toml` auth settings (no `[remotes]` block is
declared), and there are no Edge Functions or storage buckets in `config.toml`
for it to deploy.

**After every merge that adds a migration:**

1. Open the merge commit on `main` and confirm **Supabase Preview** is green.
   Its details link opens the project's branch logs if it isn't.
2. Confirm the `/api/health` schema probe reads `ok` (§4).

The integration validates the whole `config.toml` before deploying, and
`[auth.hook.send_email]` reads `env(SEND_EMAIL_HOOK_SECRET)`. That must therefore
be set as a Supabase **project secret** (Dashboard → Edge Functions → Secrets,
or `npx supabase secrets set SEND_EMAIL_HOOK_SECRET=…`) with the same `v1,whsec_…`
value the Auth hook uses and Vercel holds as `SUPABASE_AUTH_HOOK_SECRET`. (The
names differ because Supabase project secrets can't start with `SUPABASE_`.) If
it's missing, the check fails with "Invalid hook config" and **no migration is
applied**.

### Fallback: applying migrations by hand

Only if the **Supabase Preview** check failed (fix its cause too), or to apply
something outside a merge:

```bash
npx supabase link --project-ref <prod-project-ref>   # once
npx supabase migration list --remote                 # see what prod is missing BEFORE pushing
npx supabase db push --remote                         # applies all pending migrations
```

**First confirm prod isn't already behind** — merged ≠ pushed, and migrations
drift quietly: more than one migration can pile up unapplied if a merge's prod
step was skipped (we once found *three* merged migrations — including a
security-hardening one — that had sat unapplied on prod for weeks). So always
run `migration list --remote` first: every migration should show a timestamp in
**both** the Local and Remote columns; any row blank in **Remote** is unapplied
and `db push` will apply it, so make sure you recognise all of them.

Two CLI gotchas (v3+), both of which `--dry-run` will surface:

- `migration list`, `db push` and `db push --dry-run` all default to the
  **local** stack — pass `--remote` to target the hosted project (otherwise it
  tries `127.0.0.1` and fails with `connection refused`, needing Docker).
- If a pending migration is dated *before* the latest one already on prod (an
  out-of-order gap), `db push` **skips** it and tells you to rerun with
  `--include-all`. Add that flag so the older file is applied too.

Always `npx supabase db push --dry-run --remote` first and confirm it lists
exactly the files you expect; then drop `--dry-run` (keeping `--remote`, plus
`--include-all` if it asked for it) to apply for real.

`db push` does **not** run `supabase/seed.sql` against a remote project — if the
PR changed seed data, apply it separately (`psql "$DB_URL" -f supabase/seed.sql`,
or paste into Studio → SQL Editor). No CLI? Paste each new migration file into
Studio → SQL Editor in filename order. See `docs/DEPLOYMENT.md` for detail.

> The CLI validates `config.toml` before any remote command, so export
> `SEND_EMAIL_HOOK_SECRET` (the `v1,whsec_…` value) locally first or it fails
> with "Invalid hook config". `db push` never pushes `config.toml`. **Never run
> `supabase config push` against production**: `config.toml` is local-dev config
> (`site_url` is `http://localhost:3000`) and would overwrite the live Auth
> settings.

**Verify:** Table Editor shows the new tables with **RLS enabled**, or the
`/api/health` schema probe reads `ok` (below).

## 2 · Supabase project settings (not in `config.toml`)

`supabase/config.toml` configures **local dev only**. Anything it declares that
lives on the hosted project must be set in the Dashboard — never with `supabase
config push`, which would overwrite live Auth settings with local-dev values.
Most common:

- **Auth Send Email hook** (branded auth mail): Dashboard → **Authentication →
  Hooks → Send Email** → enable, URI `https://<prod-domain>/api/auth/send-email`,
  generate the `v1,whsec_…` secret. Then set that exact secret as
  `SUPABASE_AUTH_HOOK_SECRET` on Vercel (step 3) **and** as the Supabase project
  secret `SEND_EMAIL_HOOK_SECRET` (§1). Full steps: `docs/SMTP_SETUP.md`.
- **CAPTCHA protection** (bot check on login, signup and reset): switch it on only
  after the steps before it in `docs/AUTH_ABUSE_PROTECTION.md`, or nobody can sign in.
- Exposed schemas, storage bucket policies, auth providers, redirect URLs.

## 3 · Environment variables

If the PR added a var to `.env.example`, set it on **Vercel → Production** and
redeploy. The launch-critical set is listed in `docs/LAUNCH_READINESS.md`
("Required prod env vars"). Unset vars **silently no-op** and disable a feature
(email, push, the support safety net, branded auth mail) with no error.

## 4 · Verify readiness (`/api/health`)

Public liveness (no auth):

```bash
curl -s https://<prod-domain>/api/health          # {"status":"ok","database":"ok",...}
```

Full readiness report (authenticated with the cron bearer):

```bash
curl -s -H "Authorization: Bearer $CRON_SECRET" "https://<prod-domain>/api/health?detail=1"
```

Confirm in the response:

- `config.criticalOk: true` — every launch-critical env group is set (any gap is
  named under `config.groups[].missing`, values never shown).
- `schema.ok: true` — every recent migration is applied (`schema.missing[]` names
  the table + the migration id that hasn't reached production).

If either is false, the code is live but a step above was missed — fix it before
telling users the feature is ready.

> Keeping the probe honest: when a migration adds a feature's core table, add its
> newest table to `SCHEMA_SENTINELS` in `src/lib/health/schema.ts`, and when a
> feature needs a new prod env var, add it to `GROUP_DEFS` in
> `src/lib/health/config.ts` and `.env.example`.
