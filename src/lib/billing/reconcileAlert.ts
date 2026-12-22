import "server-only";
import { renderBrandedEmail } from "@/lib/email/layout";
import { sendBrandedEmail } from "@/lib/email/brevo";
import type { ReconcileReport } from "@/lib/billing/reconcile";

/**
 * Email the operator when a nightly Stripe reconciliation finds something
 * (security remediation, Wave 4 follow-up). Vercel's alerts can't fire on a log
 * keyword, so the `stripe_reconcile_alert` log lines alone would go unseen.
 *
 * ONE email per run, and only when the run found something: drift it fixed,
 * orphans it couldn't fix, or errors. A clean night sends nothing. Webhook
 * failures are covered too, indirectly: a webhook that failed leaves drift,
 * which the next nightly run finds and reports here (and Stripe emails account
 * admins itself when an endpoint keeps failing).
 *
 * Goes to OPS_ALERT_EMAIL; unset = no email (logs only). Ids only, never PII.
 */
const MAX_LISTED = 20;

export function buildReconcileAlertEmail(report: ReconcileReport): { subject: string; html: string; text: string } | null {
  const fixed = report.synced.length;
  const orphans = report.orphans.length;
  const errors = report.errors.length;
  if (report.dryRun || (fixed === 0 && orphans === 0 && errors === 0)) return null;

  const lines: string[] = [
    ...report.orphans.slice(0, MAX_LISTED).map(
      (o) => `Needs a look: ${o.kind} — ${o.stripe_subscription_id ?? "no subscription id"}${o.detail ? ` (${o.detail})` : ""}`
    ),
    ...report.errors.slice(0, MAX_LISTED).map((e) => `Error: ${e.stripe_subscription_id} — ${e.cause}`),
    ...report.synced.slice(0, MAX_LISTED).map((s) => `Fixed: ${s.path} ${s.stripe_subscription_id} (${s.reason}${s.fields.length ? `: ${s.fields.join(", ")}` : ""})`),
  ];
  const listedAll = orphans <= MAX_LISTED && errors <= MAX_LISTED && fixed <= MAX_LISTED;

  const needsAction = orphans > 0 || errors > 0;
  const subject = needsAction
    ? `Stripe check: ${orphans + errors} item${orphans + errors === 1 ? "" : "s"} need a look`
    : `Stripe check: fixed ${fixed} subscription${fixed === 1 ? "" : "s"} that had drifted`;

  const paragraphs = [
    needsAction
      ? "Last night's Stripe reconciliation found subscriptions it could not safely fix on its own. Nothing was changed for those; please check them in the Stripe dashboard."
      : "Last night's Stripe reconciliation found subscriptions that didn't match Stripe and corrected them. This usually means a webhook was missed, so it's worth checking the webhook endpoint's recent deliveries in Stripe.",
    ...lines,
    ...(listedAll ? [] : ["More items than shown here: search the Vercel logs for stripe_reconcile_alert."]),
  ];

  const { html, text } = renderBrandedEmail({
    preheader: subject,
    heading: needsAction ? "Stripe check needs a look" : "Stripe check fixed some drift",
    paragraphs,
    details: [
      { label: "Subscriptions checked", value: String(report.stripeSubscriptions) },
      { label: "Already in sync", value: String(report.inSync) },
      { label: "Fixed", value: String(fixed) },
      { label: "Need a look", value: String(orphans) },
      { label: "Errors", value: String(errors) },
    ],
    signoff: null,
    footerNote: "Sent by the nightly /api/jobs/reconcile-stripe job to OPS_ALERT_EMAIL.",
  });
  return { subject, html, text };
}

/** Never throws: an alert failure must not fail the job (it is still logged). */
export async function sendReconcileAlert(report: ReconcileReport): Promise<"sent" | "nothing_to_send" | "no_recipient" | "failed"> {
  const email = buildReconcileAlertEmail(report);
  if (!email) return "nothing_to_send";
  const to = process.env.OPS_ALERT_EMAIL?.trim();
  if (!to) return "no_recipient";
  try {
    const res = await sendBrandedEmail({ to, ...email });
    return res.ok ? "sent" : "failed";
  } catch {
    return "failed";
  }
}
