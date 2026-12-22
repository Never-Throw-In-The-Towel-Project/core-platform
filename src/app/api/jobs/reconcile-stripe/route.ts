import { NextResponse, type NextRequest } from "next/server";
import { verifyCronRequest } from "@/lib/auth/cron";
import { isStripeConfigured } from "@/lib/stripe/client";
import { proPriceId } from "@/lib/billing/plans";
import { runReconciliation } from "@/lib/billing/reconcile";
import { sendReconcileAlert } from "@/lib/billing/reconcileAlert";

/**
 * Nightly Stripe ↔ subscription-table reconciliation (vercel.json, 04:00 UTC).
 * Fixes drift by re-running the webhook's own sync and alerts on anything it
 * can't safely fix; see src/lib/billing/reconcile.ts for the rules.
 *
 * Protected like every other job: the CRON_SECRET bearer Vercel Cron sends,
 * constant-time and fail-closed (src/lib/auth/cron.ts). `?dryRun=1` reports what
 * it would sync without writing anything, for a first look at production.
 *
 * Alerting: one `stripe_reconcile_alert` JSON line per orphan (capped, with the
 * full count in the summary) and one `stripe_reconcile_summary` line per run.
 * A run that found anything also posts ONE message to the team's Google Chat
 * room (src/lib/billing/reconcileAlert.ts), because Vercel can't alert on a log line.
 * A run that hit errors returns 500 so the cron shows as failed in Vercel.
 */
export const dynamic = "force-dynamic";

/** Enough to see a pattern without flooding the logs if something is badly off. */
const MAX_ALERT_LINES = 100;

export async function GET(request: NextRequest) {
  if (!(await verifyCronRequest(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  if (!isStripeConfigured()) {
    // Billing isn't wired up on this deployment (pre-launch / preview): nothing
    // to reconcile. Logged so a production deploy missing the key is visible.
    console.warn(JSON.stringify({ event: "stripe_reconcile_skipped", reason: "stripe_not_configured" }));
    return NextResponse.json({ ok: true, skipped: "stripe_not_configured" });
  }
  if (!proPriceId("month") || !proPriceId("year")) {
    // Without both Pro price ids every live member subscription would look like
    // an unexpected price. That's a config fault, not a billing one: fail loud.
    console.error(JSON.stringify({ event: "stripe_reconcile_failed", reason: "pro_prices_not_configured" }));
    return NextResponse.json({ error: "STRIPE_PRICE_PRO_MONTHLY / STRIPE_PRICE_PRO_ANNUAL not set" }, { status: 500 });
  }

  const dryRun = request.nextUrl.searchParams.get("dryRun") === "1";

  let report;
  try {
    report = await runReconciliation({ dryRun });
  } catch (err) {
    // Listing Stripe or reading the tables failed: nothing was compared.
    console.error(JSON.stringify({ event: "stripe_reconcile_failed", reason: "load_failed", cause: String(err).slice(0, 300) }));
    return NextResponse.json({ error: "reconciliation failed" }, { status: 500 });
  }

  for (const orphan of report.orphans.slice(0, MAX_ALERT_LINES)) {
    console.error(JSON.stringify({ event: "stripe_reconcile_alert", dry_run: dryRun, ...orphan }));
  }
  const summary = {
    event: "stripe_reconcile_summary",
    dry_run: dryRun,
    stripe_subscriptions: report.stripeSubscriptions,
    in_sync: report.inSync,
    synced: report.synced.length,
    would_sync: report.wouldSync.length,
    orphans: report.orphans.length,
    errors: report.errors.length,
  };
  const alertEmail = await sendReconcileAlert(report);
  (report.orphans.length || report.errors.length ? console.error : console.log)(
    JSON.stringify({ ...summary, alert_email: alertEmail })
  );

  const status = report.errors.length ? 500 : 200;
  return NextResponse.json({ ok: status === 200, ...report }, { status });
}
