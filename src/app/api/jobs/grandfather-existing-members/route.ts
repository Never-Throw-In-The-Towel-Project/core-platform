import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import { verifyCronRequest } from "@/lib/auth/cron";
import { DIRECT_COMPANY_ID } from "@/lib/tenant/constants";
import { startAppTrial } from "@/lib/billing/trial";
import { getUserEmail, sendGrandfatherEmail } from "@/lib/billing/notifications";

/**
 * Launch cut-over (Phase 1 B2C — PR 7). A ONE-OFF job, deliberately NOT in
 * vercel.json's recurring crons and NOT a migration: a migration would fire at
 * deploy (now, mid-test), but the grace trial must start at LAUNCH. So this lands
 * as code and is triggered by hand once, at go-live, with the CRON_SECRET bearer:
 *
 *   # preview first — who would be granted + emailed, no writes:
 *   curl -H "Authorization: Bearer $CRON_SECRET" ".../api/jobs/grandfather-existing-members?dryRun=1"
 *   # then execute:
 *   curl -H "Authorization: Bearer $CRON_SECRET" ".../api/jobs/grandfather-existing-members"
 *
 * It grants every current Direct member the no-card 7-day Pro trial and emails
 * them, so nobody is suddenly locked out of features they use today. The grant is
 * startAppTrial (the single source of truth for the one-trial-ever guard), so the
 * job is safe to re-run: a member who already has a trial or a Stripe subscription
 * is skipped and not re-emailed.
 *
 * OFF BY DEFAULT (security remediation L3). The job grants Pro to, and emails,
 * every Direct member, so a leaked CRON_SECRET must not be enough to fire it any
 * time after launch. It runs only while GRANDFATHER_ENABLED is exactly "true":
 * set it on Vercel (Production) for the launch run, redeploy, dry-run, execute,
 * then REMOVE it and redeploy. While unset it answers 404 before any auth or DB
 * work, so it looks like no endpoint at all. A later PR deletes this route.
 */

/** The launch-only switch. Exactly "true" (not "1"/"yes") so a stray value can't
 *  turn a mass grant + email on by accident. */
function isGrandfatherEnabled(): boolean {
  return process.env.GRANDFATHER_ENABLED === "true";
}

export async function GET(request: NextRequest) {
  if (!isGrandfatherEnabled()) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  if (!(await verifyCronRequest(request))) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const base = process.env.NEXT_PUBLIC_SITE_URL;
  if (!base) {
    return NextResponse.json({ error: "NEXT_PUBLIC_SITE_URL not set" }, { status: 500 });
  }
  const settingsUrl = new URL("/settings", base).toString();
  const dryRun = request.nextUrl.searchParams.get("dryRun") === "1";

  const admin = createAdminClient();

  // Every Direct-company member (only they are B2C-gated; partner members + admins
  // already have full access, so a trial would be meaningless for them).
  // Paged (finding E6/E7): a B2C Direct base over 1000 would otherwise be truncated
  // to an arbitrary 1000, silently skipping the rest from the grace trial + email.
  // Ordered by the PK. fetchAllRows throws on error → same fail-loud 500 as before.
  let ids: string[];
  try {
    const members = await fetchAllRows<{ id: string }>((from, to) =>
      admin
        .from("profiles")
        .select("id")
        .eq("company_id", DIRECT_COMPANY_ID)
        .eq("role", "employee")
        .order("id", { ascending: true })
        .range(from, to)
    );
    ids = members.map((m) => m.id);
  } catch {
    return NextResponse.json({ error: "failed to load members" }, { status: 500 });
  }

  if (dryRun) {
    // Read-only preview: who WOULD get a trial — mirrors startAppTrial's guards
    // (no prior trial, no Stripe subscription) as two bulk reads.
    const [trialed, stripeSubs] = await Promise.all([
      fetchAllRows<{ user_id: string }>((from, to) =>
        admin
          .from("billing_customers")
          .select("user_id")
          .not("trial_started_at", "is", null)
          .order("user_id", { ascending: true })
          .range(from, to)
      ),
      fetchAllRows<{ user_id: string }>((from, to) =>
        admin
          .from("subscriptions")
          .select("user_id")
          .eq("source", "stripe")
          .order("user_id", { ascending: true })
          .range(from, to)
      ),
    ]);
    const trialedSet = new Set(trialed.map((r) => r.user_id));
    const stripeSet = new Set(stripeSubs.map((r) => r.user_id));
    const eligible = ids.filter((id) => !trialedSet.has(id) && !stripeSet.has(id)).length;
    return NextResponse.json({ ok: true, dryRun: true, total: ids.length, wouldGrant: eligible });
  }

  let granted = 0;
  let emailed = 0;
  let skipped = 0;
  let failed = 0;
  for (const id of ids) {
    const res = await startAppTrial({ userId: id, companyId: DIRECT_COMPANY_ID, role: "employee" });
    if (res.ok) {
      granted += 1;
      const email = await getUserEmail(id);
      if (email) {
        const sent = await sendGrandfatherEmail(email, settingsUrl);
        if (sent.ok) emailed += 1;
      }
    } else if (res.reason === "error") {
      // A real write failure for this member; the rest of the batch still runs.
      failed += 1;
    } else {
      // not_eligible / already_used / already_subscribed — expected, idempotent skip.
      skipped += 1;
    }
  }

  return NextResponse.json({ ok: true, total: ids.length, granted, emailed, skipped, failed });
}
