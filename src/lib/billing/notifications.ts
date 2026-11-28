import "server-only";
import { renderBrandedEmail } from "@/lib/email/layout";
import { sendBrandedEmail } from "@/lib/email/brevo";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Billing lifecycle emails (Phase 1 B2C — PR 6).
 *
 * The 7-day Pro trial is an APP-level trial (source 'app_trial', no card, no
 * Stripe subscription) — so Stripe can't remind the member it's ending; only we
 * can. The trial-reminders cron (src/app/api/jobs/trial-reminders) uses these to
 * nudge a member a day or two before their trial lapses.
 *
 * The email builders are PURE ({subject,html,text}) and unit-tested; the send
 * wrappers and the auth-admin email lookup are the server-only I/O around them.
 * Failed-PAYMENT dunning emails are deliberately NOT here: Stripe sends those
 * natively (Dashboard → Billing → Customer emails), and our in-app past_due
 * surfaces (Settings billing + the /upgrade notice) cover the in-product nudge.
 */

/** Human phrasing for how long is left: the cron reminds inside a 2-day window. */
function endsWhen(daysLeft: number): string {
  return daysLeft <= 1 ? "tomorrow" : `in ${daysLeft} days`;
}

/** Trial-ending reminder. Pure + testable. `settingsUrl` is the absolute link
 *  to the member's billing settings (where they add a card to keep Pro). */
export function buildTrialEndingEmail(
  daysLeft: number,
  settingsUrl: string
): { subject: string; html: string; text: string } {
  const when = endsWhen(daysLeft);
  const { html, text } = renderBrandedEmail({
    preheader: `Your free trial ends ${when} — add a card to keep Pro.`,
    heading: `Your free trial ends ${when}`,
    paragraphs: [
      "You've been on the full NTITT Pro experience — your morning and night routines, the weekly planner and reviews, the Library, challenges and the community.",
      "To keep all of that when your trial ends, add a card. Prefer not to? You'll simply move to the free plan — you keep your account and everything in it either way.",
    ],
    button: { label: "Keep my Pro access", url: settingsUrl },
    afterButton: ["No charge until you add a card, and you can cancel any time."],
  });
  return { subject: `Your NTITT Pro trial ends ${when}`, html, text };
}

/** Look up a member's email via the service-role auth admin API. Returns null
 *  (never throws) when the user is gone or the lookup fails, so a single bad row
 *  can't wedge a batch cron. */
export async function getUserEmail(userId: string): Promise<string | null> {
  try {
    const admin = createAdminClient();
    const { data, error } = await admin.auth.admin.getUserById(userId);
    if (error) return null;
    return data.user?.email ?? null;
  } catch {
    return null;
  }
}

/** Send the trial-ending reminder. Degrades (never throws) on a send failure,
 *  mirroring sendBrandedEmail's own graceful no-op. */
export async function sendTrialEndingEmail(
  to: string,
  daysLeft: number,
  settingsUrl: string
): Promise<{ ok: boolean; error?: string }> {
  const { subject, html, text } = buildTrialEndingEmail(daysLeft, settingsUrl);
  return sendBrandedEmail({ to, subject, html, text });
}

/** Launch cut-over "grandfather" email: tells an existing Direct member that Pro
 *  has launched and we've started a free 7-day trial on their account, so nothing
 *  they use today stops working. Pure + testable. */
export function buildGrandfatherEmail(settingsUrl: string): { subject: string; html: string; text: string } {
  const { html, text } = renderBrandedEmail({
    preheader: "We've started a free Pro trial on your account — nothing changes for 7 days.",
    heading: "Your Pro access — on us for 7 days",
    paragraphs: [
      "We've just introduced NTITT Pro, and because you're already part of the community we've started a free 7-day Pro trial on your account. Everything you use today keeps working, exactly as it is.",
      "To keep Pro after the trial, add a card in your settings. Prefer not to? You'll move to the free plan — you keep your account and all your data, and Get Support and Events stay open to you.",
    ],
    button: { label: "See your plan", url: settingsUrl },
    afterButton: ["No card needed for the trial, and you can cancel any time."],
  });
  return { subject: "Your NTITT Pro trial has started", html, text };
}

/** Send the launch grandfather email. Degrades (never throws) on a send failure. */
export async function sendGrandfatherEmail(
  to: string,
  settingsUrl: string
): Promise<{ ok: boolean; error?: string }> {
  const { subject, html, text } = buildGrandfatherEmail(settingsUrl);
  return sendBrandedEmail({ to, subject, html, text });
}

/** Company past-due alert (Phase 2 B5 B2B). Sent to a partner company's billing
 *  contact when its licence payment fails. Pure + testable. */
export function buildCompanyPastDueEmail(
  companyName: string,
  manageUrl: string
): { subject: string; html: string; text: string } {
  const { html, text } = renderBrandedEmail({
    preheader: `We couldn't take the latest payment for ${companyName}'s NTITT licence.`,
    heading: "There's a problem with your NTITT payment",
    paragraphs: [
      `We weren't able to take the latest payment for ${companyName}'s NTITT licence — usually an expired card or an unpaid invoice.`,
      "Your team keeps full access for now while it's sorted. To avoid any interruption, please settle the outstanding invoice or update the payment details, or contact the NTITT team and we'll help.",
    ],
    button: { label: "Open your workspace", url: manageUrl },
    afterButton: ["If you've already sorted this, thank you — no further action is needed."],
    signoff: null,
    footerNote: "This note went to your organisation's billing contact.",
  });
  return { subject: `Action needed: ${companyName}'s NTITT payment`, html, text };
}

/** Email a partner company's billing contact that its licence is past_due. Looks
 *  up the company's name + support-contact email; degrades (never throws) so it
 *  can be fired from the webhook without affecting the ACK. */
export async function notifyCompanyPastDue(companyId: string): Promise<void> {
  const base = process.env.NEXT_PUBLIC_SITE_URL;
  if (!base) return;
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("companies")
      .select("name, support_contact_email")
      .eq("id", companyId)
      .maybeSingle();
    const email = (data?.support_contact_email as string | null | undefined) ?? null;
    if (!email) return;
    const name = (data?.name as string | undefined) ?? "your organisation";
    const manageUrl = new URL("/workspace/settings", base).toString();
    const { subject, html, text } = buildCompanyPastDueEmail(name, manageUrl);
    await sendBrandedEmail({ to: email, subject, html, text });
  } catch (err) {
    console.error("[company-billing] past-due notify failed", { companyId, cause: String(err) });
  }
}
