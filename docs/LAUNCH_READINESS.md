# Launch Readiness

_Assessment date: 2026-08-14. Method: a four-dimension read-only audit of the
codebase — content population, onboarding & first-run, operational config, and
compliance/legal/polish. This is the punch-list to get from "feature-complete"
to "a real client's staff can use it on day one."_

## Executive summary

The platform is **engineering-solid**: clean code (no TODO/FIXME/console.log in
`src`), strong accessibility, a sound RLS privacy boundary, fail-closed cron
auth, branded error boundaries, and graceful empty states almost everywhere.

The launch gaps are **not** in the core product — they cluster in three areas:

1. **Operator & admin tooling / onboarding** — there is no in-app way to create a
   client company or the first super-admin, and admins can't reach their own
   surfaces on mobile. A launch currently needs an engineer in the database.
2. **Legal / compliance** — for a UK product holding health-adjacent data there is
   no privacy policy, terms, signup consent, or in-product data rights (GDPR).
3. **Content & operational config** — the catalogue ships empty with no in-app
   edit/delete, and a set of prod env vars / a Vercel-Pro dependency must be
   provisioned or safety-critical email/SMS/escalation silently no-ops.

Each item below is tagged by **owner**: 🛠️ _Build_ (a code change we make),
⚙️ _Configure_ (prod env / infra the operator sets), 📝 _Provide_ (content or
legal copy only NTITT can supply).

---

## Launch-blocking

### Operator & admin tooling / onboarding
- ✅ **DONE — Admins can reach admin surfaces on mobile.** The header admin links
  (Dashboard / Studio / Moderation / Invite) are no longer `md:inline`-hidden.
- ✅ **DONE — Company-creation surface.** `createCompany` (ntitt_admin, service-role
  after `requireNtittAdmin`) + a "Create a company" form on `/admin/invite`; new
  companies appear in the invite dropdown immediately. No more hand-written SQL.
- ⚙️ **First `ntitt_admin` bootstrap is documented** (DEPLOYMENT.md §3 — insert an
  internal company + add a user + set `role = ntitt_admin`). With the create-company
  UI, that manual step is now only for the very first internal admin, not per client.
- ✅ **DONE — Push is prompted in onboarding.** A non-blocking "Turn on reminders"
  prompt sits right after the reminder times in the schedule step (shared push
  logic with the Settings toggle), so a new user is actually asked to grant push
  and the reminder loop works. Optional; can still be enabled later in Settings.
- 🛠️ **Timezone is never captured in onboarding** (defaults `Europe/London`).
  _Deferred: the first launch is UK-only, so this is a fast-follow — becomes
  launch-blocking only when onboarding non-UK users._

### Legal / compliance (📝 NTITT's solicitor replaces the copy; 🛠️ we built the surface)
- ✅ **DONE (draft) — Privacy policy** at `/privacy` and **Terms** at `/terms`, with a
  prominent "Draft — pending legal review" banner. Starter copy drawn from the
  platform's actual behaviour; **📝 your solicitor must review + replace before launch.**
- ✅ **DONE — Signup consent.** A required "I agree to the Terms and Privacy Policy"
  checkbox (linked) on `/signup`, re-validated server-side. Footer links added.
- ✅ **DONE — In-product GDPR rights** in Settings: **personal-data export** (Arts.
  15/20 — a JSON download of the member's own profile, routines, reviews, steps,
  badges and community posts) and **account deletion** (Art. 17 — typed-DELETE
  confirmation; cascades all the member's data, anonymises any authorship refs
  first so it works for any user).

### Content & operational config
- ✅ **DONE — Edit / unpublish / delete for content items.** Per-item **Edit**
  (`/admin/content/[id]/edit` → `updateContentItem`) plus Publish/Unpublish + Delete
  controls in the Studio list, all RLS-gated. A bad item can now be fixed in place
  (change any field, swap the media/type, re-target channels) — no more delete +
  recreate, and no more SQL.
- ✅ **DONE — Vimeo IDs are validated** on create (numeric-only), so a mistyped ID or
  a pasted URL is rejected at the form instead of rendering a broken player.
- 📝 **The catalogue ships empty.** No seeded content/challenges; the headline
  search-first Library is barren on day one. Needs a real launch catalogue loaded.
  **🛠️ Loading it is now fast:** the Studio has a **CSV bulk importer** (paste or
  `.csv`; all-or-nothing validation through the single-add schema; video + external-URL
  document/image rows; format guide `docs/CONTENT_IMPORT.md`). So this is now a 📝
  content-supply task, not an engineering one — but still needs NTITT's real catalogue.
- ⚙️ **Provision prod env vars** (full list below). Several **silently no-op** when
  unset and disable safety-critical email/SMS/escalation with no signal.
- ⚙️ **Confirm Vercel plan is Pro** — the `*/15` support-monitor and push crons do
  not run on Hobby (once-daily cap), silently.
- ⚙️ **Configure Supabase Auth SMTP** — invites/magic-links/confirmations ride
  Supabase Auth email, whose built-in mailer caps near ~2/hour, so bulk day-one
  invites won't deliver. **🛠️ Codebase side is now done:** `config.toml`
  `[auth.email.smtp]` (Brevo relay, env-interpolated secret), branded templates in
  `supabase/templates/`, and a raised send rate limit are committed. **⚙️ Operator
  side remains:** verify the `ntitt.co.uk` sender domain in Brevo (SPF/DKIM/DMARC),
  generate a Brevo **SMTP key**, and set it on the Supabase project. Full steps:
  **`docs/SMTP_SETUP.md`**.
- ✅ **DONE — Two hard-fail env paths now degrade instead of crashing.** Every
  `new URL(…, NEXT_PUBLIC_SITE_URL)` is guarded: the magic-link and signup
  actions build the callback URL inside the same try/catch that already wraps
  `createClient` (`auth.ts`, `signup.ts` → a friendly inline "couldn't
  send/create…" state, regression-tested in `signup.test.ts`); invites resolve
  it via `buildInviteRedirect()` (returns `null` → `INVITE_MISCONFIGURED`, never
  throws); and the support-ack / challenge-confirm URL builders early-return
  when the var is unset. Web push is gated by `isPushConfigured()`
  (`sendPush.ts`), which wraps `setVapidDetails` in try/catch and never throws;
  the dispatch cron calls it **once up front** and returns **503 with no dedup
  rows written** when VAPID is unset, so reminders resume the moment the config
  is fixed rather than being silently suppressed for the day.
- ✅ **DONE — Readiness `/api/health` + cron hardening.** `/api/health` is now a
  real readiness probe: public mode does a DB round-trip (200/503 for uptime
  monitors, no secrets leaked); an auth-gated `?detail=1` (same `CRON_SECRET`
  bearer as the crons) reports which **critical env groups are set** — the direct
  answer to the "silently no-op when unset" risk below (`src/lib/health/config.ts`,
  unit-tested). Two crash-prone crons hardened to degrade instead of 500-ing the
  whole run: `generate-90-day-impact-reports` (was silently reporting success on a
  read error; now guards it and isolates each company) and the safety-critical
  `monitor-support-response-time` (per-request isolation so one failed escalation
  no longer starves the rest of the overdue queue). Both count failures + log
  `[cron:*]` lines.
- 🛠️ **Still open:** error tracking (Sentry/equiv.) and **central _push_ cron-failure
  alerting** (email/pager when a job fails). The health endpoint + structured
  `[cron:*]` logs make failures visible on a pull; a push alert needs an ops
  address — a scoped follow-up.

### Required prod env vars (⚙️ the config checklist)
Hard-fail if unset: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`,
`SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_SITE_URL`, VAPID trio
(`NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`).
Silently degrade but disable a launch-critical feature: `CRON_SECRET` (all jobs
401), `SUPPORT_ACK_TOKEN_SECRET` (support ack→monitor loop), `BREVO_API_KEY` /
`BREVO_SENDER_EMAIL` (all email), `SUPABASE_AUTH_HOOK_SECRET` (branded auth mail —
unset means auth emails fall back to Supabase's default "powered by Supabase"
sender; the hook must ALSO be enabled on the Supabase project, see
`docs/POST_MERGE_PROD_CHECKLIST.md`), Twilio trio (support SMS),
`NTITT_FALLBACK_CONTACT_PHONE` / `_EMAIL` (the "nobody responded" safety net, and
where a company's 4th+ support alert in an hour goes), `NEXT_PUBLIC_TURNSTILE_SITE_KEY`
/ `TURNSTILE_SECRET_KEY` (guest event booking bot check — guest booking is refused
until both are set).
Feature-optional: `ANTHROPIC_API_KEY` / `ANTHROPIC_MODEL` (AI Studio assist),
`HELPLINE_NUMBER` (defaults to Samaritans), `NEXT_PUBLIC_APP_ROOT_DOMAIN`.

### SEO / discoverability (🛠️)
- ✅ **DONE — Open Graph / Twitter tags + `metadataBase` + a title template** (lane 1).
- ✅ **DONE — `robots.ts` + `sitemap.ts`** for the public marketing routes (lane 1).

---

## Nice-to-have (post-launch or fast-follow)

- 🛠️ Branded `not-found.tsx` (currently Next's unstyled 404) and a `loading.tsx`.
- ✅ **DONE — Bulk/CSV import for the initial content load** (`ContentImportForm` +
  `importContentItems`, shared `csvImport.ts` parser). Turns loading the day-one
  catalogue from an hours-long one-at-a-time slog into a single paste/upload.
  **Challenge-day sequencing is also done** (`ChallengeDayImportForm` +
  `importChallengeDays`, `challengeImport.ts`): a per-challenge CSV lays out the
  whole `day → content → prompt` plan at once, reusing the same tokenizer and
  all-or-nothing contract. Both are `ntitt_admin`-only and RLS-gated.
- ✅ **DONE — `/api/health`** readiness probe (see Launch-blocking above). Central
  _push_ cron-failure alerting (email/pager) is the remaining piece.
- 🛠️ Per-page titles + `title.template` (every marketing page shares one `<title>`);
  an `opengraph-image`.
- 🛠️ Gate provisional rank names on `rank.confirmed` (`ProgressBand.tsx:39` renders
  unapproved names; the `confirmed` flag is never checked) — or get names signed off.
- 🛠️ "Day 0 · Week N" reads oddly for a brand-new user (`home/page.tsx:281`).
- ✅ **DONE — Role-aware onboarding.** HR (`hr_admin`) and NTITT (`ntitt_admin`)
  admins now get a short, role-appropriate first-run (`StaffOnboarding` +
  `completeStaffOnboarding`) — welcome, optional password, display name — instead
  of the employee routine-setup flow they were previously forced through. The
  onboarding gate is enforced on the `(company)` and `admin` layouts too, and
  role-aware landing drops HR on `/workspace`, admins on `/admin`.
- 🛠️ Onboarding Sunday time is labelled "Optional" but the input is `required`.
- 🛠️ Dashboard shows no headcount until the first cron aggregation runs.
- ⚙️ Stagger `aggregate-step-challenges` off the shared 02:00 slot; tighten the
  support monitor toward the 15-min SLA. Fix `.env.example` drift (add
  `ANTHROPIC_API_KEY`/`ANTHROPIC_MODEL`, drop the
  unused `VIMEO_ACCESS_TOKEN`). Add an error check to the silent `pending` query
  in `monitor-support-response-time`.
- 🛠️ Cosmetic content: duration/thumbnails never captured; challenge day-picker
  lists drafts unfiltered.
- 🛠️ Optional cookie notice (low urgency — no third-party tracking found).

---

## Already solid (no action needed)

Cron→route wiring (all 5 jobs scheduled, 1:1) and cron auth (fail-closed,
constant-time, no unauthenticated job route); Twilio webhook HMAC verification;
branded `error.tsx` + `global-error.tsx` with the crisis helpline; accessibility
(exemplary crisis dialog, labelled forms, ARIA nav); PWA manifest + favicons;
no third-party trackers; empty states across Today/Journey/Community/Wins/
challenge/dashboard degrade cleanly; recorded-consent flows for podcast guests
and community/challenge opt-in; the RLS privacy boundary between personal data
and employer aggregates. Code hygiene is clean.
