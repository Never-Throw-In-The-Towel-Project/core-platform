import "server-only";
import { postChatAlert, type ChatAlertResult } from "@/lib/ops/chatAlert";
import type { ReconcileReport } from "@/lib/billing/reconcile";

/**
 * Tell the team's Google Chat room when a nightly Stripe reconciliation finds
 * something. ONE message per run, and only when the run fixed drift, found
 * orphans it couldn't fix, or hit errors; a clean night and a dry run post
 * nothing. Ids and counts only.
 */
const MAX_LISTED = 15;

export function buildReconcileAlertText(report: ReconcileReport): string | null {
  const fixed = report.synced.length;
  const orphans = report.orphans.length;
  const errors = report.errors.length;
  if (report.dryRun || (fixed === 0 && orphans === 0 && errors === 0)) return null;

  const needsAction = orphans > 0 || errors > 0;
  const lines: string[] = [
    needsAction
      ? `⚠️ *Stripe nightly check: ${orphans + errors} item${orphans + errors === 1 ? "" : "s"} need a look*`
      : `🔧 *Stripe nightly check fixed ${fixed} subscription${fixed === 1 ? "" : "s"} that had drifted*`,
    `Checked ${report.stripeSubscriptions} · in sync ${report.inSync} · fixed ${fixed} · need a look ${orphans} · errors ${errors}`,
  ];
  if (needsAction) lines.push("Nothing was changed for the items below. Check them in the Stripe dashboard.");
  else lines.push("This usually means a webhook was missed: check the endpoint's recent deliveries in Stripe.");

  for (const o of report.orphans.slice(0, MAX_LISTED)) {
    lines.push(`• ${o.kind}: ${o.stripe_subscription_id ?? "no subscription id"}${o.detail ? ` (${o.detail})` : ""}`);
  }
  for (const e of report.errors.slice(0, MAX_LISTED)) lines.push(`• error: ${e.stripe_subscription_id}: ${e.cause}`);
  for (const s of report.synced.slice(0, MAX_LISTED)) {
    lines.push(`• fixed ${s.path} ${s.stripe_subscription_id} (${s.reason}${s.fields.length ? `: ${s.fields.join(", ")}` : ""})`);
  }
  if (orphans > MAX_LISTED || errors > MAX_LISTED || fixed > MAX_LISTED) {
    lines.push("More than shown: search the Vercel logs for stripe_reconcile_alert.");
  }
  return lines.join("\n");
}

export async function sendReconcileAlert(report: ReconcileReport): Promise<ChatAlertResult | "nothing_to_send"> {
  const text = buildReconcileAlertText(report);
  if (!text) return "nothing_to_send";
  return postChatAlert(text);
}
