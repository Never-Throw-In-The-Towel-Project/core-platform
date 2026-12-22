# Login and signup abuse protection

Covers the four public account forms: password login, sign-in link, signup and
password reset. Guest event booking has its own bot check
(`src/lib/security/turnstile.ts`).

| Layer | Stops | Where it lives | Needs switching on? |
| --- | --- | --- | --- |
| Bot check (Cloudflare Turnstile) | Scripts, including ones that skip our site and call Supabase Auth directly | Widget: `AuthCaptcha.tsx`. Enforced by Supabase Auth | **Yes**, steps below |
| Request limits | Password guessing, flooding someone's inbox | `src/lib/security/authRateLimit.ts` and `private.auth_rate_limits` | No, live once deployed |
| Vercel Firewall | Large floods, before they reach the app | Vercel dashboard | **Yes**, steps below |

## Request limits

| Form | One connection | One email from one connection | One email from anywhere |
| --- | --- | --- | --- |
| Password login | 100 in 15 min | 10 in 15 min | 50 an hour |
| Sign-in link | 100 an hour | n/a | 5 an hour |
| Password reset | 50 an hour | n/a | 5 an hour |
| Signup | 100 an hour | n/a | 5 an hour |

- Every attempt counts, successful or not, so a refusal reveals nothing about
  whether an account exists.
- The connection limits are high on purpose: a whole workplace can share one.
  Before a large sign-up session at one company, check they are high enough.
- If the counter can't be reached, the attempt goes ahead and
  `auth_rate_limit_unavailable` is logged. Refusals log `auth_rate_limited`.
- Emails and IP addresses are stored only as keyed hashes. Expired rows are
  tidied away by later attempts.
- To change a number, edit `AUTH_RATE_LIMITS`. No migration is needed.

## Keeping membership private

The sign-in link and password reset forms give the same answer, after the same
time (1.5 seconds), whether or not the email has an account
(`src/lib/auth/neutralSend.ts`). Real send failures are logged as
`auth_email_not_sent`, so **a member who gets no email sees no error**: look for
that line if someone reports it.

**What this can't cover:** Supabase Auth can also be called directly with the
site's public key, and there it still answers differently for an unknown email.
Supabase has no setting to change that. The bot check below is what stops scripts
from doing it in bulk, so this protection isn't complete until it is on.

## Switching on the bot check

**Do these in order.** With step 4 done before step 3, every login is refused.

1. In Cloudflare → Turnstile, create a **Managed** widget (or reuse the guest
   booking one) and add `neverthrowinthetowel.uk` as a hostname.
2. On Vercel (Production), set `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and
   `TURNSTILE_SECRET_KEY` from that widget, then **redeploy**. The site key is
   built into the pages, so it does nothing until a new deployment.
3. On the live site, check that the widget shows and completes on `/login` (both
   the link and password versions), `/signup` and `/forgot-password`. Check a
   company subdomain and the admin site too.
4. In Supabase → Authentication → **Bot and Abuse Protection**, turn on **Enable
   CAPTCHA protection**, choose **Turnstile**, and paste the **secret key** from
   the same widget. Save.
5. Straight away, in a private window: sign in by password, request a sign-in
   link, request a reset, and sign up with a test address.

**If sign-in breaks:** turn the Supabase setting off again. It needs no deploy.

People already signed in are unaffected, because session refreshes skip the
check. So do company and HR invites, which use the service-role key.

Vercel preview sites use other hostnames, so the check won't complete there
unless they are added to the widget. If previews share the production Supabase
project, signing in on them stops working after step 4 without that.

## Vercel Firewall

Vercel → project → Firewall → add a rate-limit rule:

- **If** the method is `POST` and the path is `/login`, `/signup` or
  `/forgot-password`, or starts with `/events/`
- **Then** limit by IP address to 60 requests a minute

Start with the action set to **Log**, look at a few days of traffic, then change
it to block. Going straight to blocking could catch a busy workplace.
