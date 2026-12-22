import "server-only";
import type Stripe from "stripe";
import { getStripe } from "@/lib/stripe/client";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/fetchAll";
import { isProPrice, mapSubscriptionToRow, syncSubscriptionFromStripe } from "@/lib/billing/sync";
import { mapCompanyRowFromStripe, syncCompanySubscriptionFromStripe } from "@/lib/billing/companyBilling";

/**
 * Nightly Stripe ↔ DB reconciliation (security remediation, Wave 4).
 *
 * The webhook is the only thing that writes subscription state, so a delivery
 * that never arrived (endpoint down past Stripe's 3-day retry window, endpoint
 * disabled, an event type not subscribed) leaves our tables silently wrong: a
 * member who paid has no Pro, or one who cancelled keeps it. This job compares
 * what Stripe holds with `subscriptions` (B2C) and `company_subscriptions` (B2B):
 *
 *   - DRIFT (we know the subscription but a field differs): fixed by running the
 *     SAME sync the webhook runs, on the subscription re-fetched from Stripe at
 *     that moment, so it can't apply anything the webhook wouldn't.
 *   - ORPHANS (something that can't be safely fixed by a sync): never touched,
 *     only alerted, one structured `stripe_reconcile_alert` log line each, for a
 *     Vercel log alert and a human to look at.
 *
 * planReconciliation is PURE (all inputs passed in) so every case is unit-tested;
 * runReconciliation does the I/O around it.
 */

/** Stripe statuses of a dead subscription (mirrors sync.ts / companyBilling.ts). */
const TERMINAL = new Set(["canceled", "incomplete_expired"]);
const isLive = (status: string | null | undefined) => Boolean(status) && !TERMINAL.has(status as string);

export type B2cRow = {
  user_id: string;
  status: string;
  price_id: string | null;
  stripe_subscription_id: string | null;
  current_period_end: string | null;
  trial_end: string | null;
  cancel_at_period_end: boolean;
};

export type CompanyRow = {
  company_id: string;
  status: string;
  stripe_subscription_id: string | null;
  stripe_customer_id: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
};

export type BillingCustomerRow = { user_id: string; stripe_customer_id: string | null };

export type OrphanKind =
  /** A live Stripe subscription we can't map to any member. */
  | "unmapped_member_subscription"
  /** A live Stripe company subscription we can't map to any company. */
  | "unmapped_company_subscription"
  /** A live member subscription on a price that isn't one of the two Pro prices. */
  | "unexpected_price"
  /** A member or company with two live Stripe subscriptions at once. */
  | "duplicate_live_subscription"
  /** Our row and the subscription's metadata name different members. */
  | "member_mismatch"
  /** Our row grants access via a Stripe subscription Stripe doesn't have. */
  | "missing_in_stripe"
  /** A live Stripe-sourced row with no subscription id at all. */
  | "row_without_subscription_id"
  /** A sync ran but declined to write (it returned ok:false). */
  | "sync_declined";

export type Orphan = {
  kind: OrphanKind;
  stripe_subscription_id: string | null;
  stripe_customer_id?: string | null;
  user_id?: string | null;
  company_id?: string | null;
  detail?: string;
};

export type SyncAction = {
  path: "member" | "company";
  stripe_subscription_id: string;
  /** Which fields differ (empty for a subscription we had no row for). */
  fields: string[];
  reason: "drift" | "missing_row";
};

export type ReconcilePlan = {
  syncs: SyncAction[];
  orphans: Orphan[];
  inSync: number;
  /** Rows that point at a live-looking subscription Stripe didn't list as live:
   *  each must be retrieved individually (it may be canceled, or gone). */
  toRetrieve: Array<{ path: "member" | "company"; stripe_subscription_id: string }>;
};

export type ReconcileInput = {
  /** Every subscription Stripe lists (Stripe's default list: everything not canceled). */
  stripeSubs: Stripe.Subscription[];
  memberRows: B2cRow[];
  companyRows: CompanyRow[];
  billingCustomers: BillingCustomerRow[];
};

const customerIdOf = (sub: Stripe.Subscription): string | null =>
  !sub.customer ? null : typeof sub.customer === "string" ? sub.customer : sub.customer.id;

const sameTime = (a: string | null, b: string | null) =>
  a === b || (a !== null && b !== null && Date.parse(a) === Date.parse(b));

/** Fields of our member row that differ from what Stripe holds now. */
export function memberDrift(sub: Stripe.Subscription, row: B2cRow): string[] {
  const want = mapSubscriptionToRow(sub, row.user_id);
  const out: string[] = [];
  if (want.status !== row.status) out.push("status");
  if (want.price_id !== row.price_id) out.push("price_id");
  if (want.stripe_subscription_id !== row.stripe_subscription_id) out.push("stripe_subscription_id");
  if (!sameTime(want.current_period_end, row.current_period_end)) out.push("current_period_end");
  if (!sameTime(want.trial_end, row.trial_end)) out.push("trial_end");
  if (want.cancel_at_period_end !== Boolean(row.cancel_at_period_end)) out.push("cancel_at_period_end");
  return out;
}

/** Fields of our company row that differ from what Stripe holds now. grace_until
 *  is ours (derived when a lapse starts), not Stripe's, so it isn't compared. */
export function companyDrift(sub: Stripe.Subscription, row: CompanyRow): string[] {
  const want = mapCompanyRowFromStripe(sub, null);
  const out: string[] = [];
  if (want.status !== row.status) out.push("status");
  if (want.stripe_subscription_id !== row.stripe_subscription_id) out.push("stripe_subscription_id");
  if (!sameTime(want.current_period_end, row.current_period_end)) out.push("current_period_end");
  if (want.cancel_at_period_end !== Boolean(row.cancel_at_period_end)) out.push("cancel_at_period_end");
  return out;
}

export function planReconciliation(input: ReconcileInput): ReconcilePlan {
  const plan: ReconcilePlan = { syncs: [], orphans: [], inSync: 0, toRetrieve: [] };

  const memberBySub = new Map<string, B2cRow>();
  const memberByUser = new Map<string, B2cRow>();
  for (const r of input.memberRows) {
    if (r.stripe_subscription_id) memberBySub.set(r.stripe_subscription_id, r);
    memberByUser.set(r.user_id, r);
  }
  const companyBySub = new Map<string, CompanyRow>();
  const companyById = new Map<string, CompanyRow>();
  const companyByCustomer = new Map<string, CompanyRow>();
  for (const r of input.companyRows) {
    if (r.stripe_subscription_id) companyBySub.set(r.stripe_subscription_id, r);
    if (r.stripe_customer_id) companyByCustomer.set(r.stripe_customer_id, r);
    companyById.set(r.company_id, r);
  }
  const userByCustomer = new Map<string, string>();
  for (const c of input.billingCustomers) {
    if (c.stripe_customer_id) userByCustomer.set(c.stripe_customer_id, c.user_id);
  }
  const liveInStripe = new Set(input.stripeSubs.filter((s) => isLive(s.status)).map((s) => s.id));
  const listed = new Set(input.stripeSubs.map((s) => s.id));

  for (const sub of input.stripeSubs) {
    const cust = customerIdOf(sub);
    const live = isLive(sub.status);
    // Same routing rule as the webhook (L2): company metadata, or a company's customer.
    const isCompany = Boolean(sub.metadata?.company_id) || (cust !== null && companyByCustomer.has(cust));

    if (isCompany) {
      const row = companyBySub.get(sub.id);
      if (row) {
        const fields = companyDrift(sub, row);
        if (fields.length) plan.syncs.push({ path: "company", stripe_subscription_id: sub.id, fields, reason: "drift" });
        else plan.inSync += 1;
        continue;
      }
      if (!live) continue; // a dead subscription we never tracked grants nothing
      const target =
        (sub.metadata?.company_id ? companyById.get(sub.metadata.company_id) : undefined) ??
        (cust ? companyByCustomer.get(cust) : undefined);
      if (!target) {
        plan.orphans.push({ kind: "unmapped_company_subscription", stripe_subscription_id: sub.id, stripe_customer_id: cust, company_id: sub.metadata?.company_id ?? null });
        continue;
      }
      if (target.stripe_subscription_id && liveInStripe.has(target.stripe_subscription_id)) {
        // Syncing would make the row point at this sub AND cancel the other in
        // Stripe (companyBilling's supersede step). A human decides which stays.
        plan.orphans.push({
          kind: "duplicate_live_subscription",
          stripe_subscription_id: sub.id,
          stripe_customer_id: cust,
          company_id: target.company_id,
          detail: `row is on ${target.stripe_subscription_id}`,
        });
        continue;
      }
      plan.syncs.push({ path: "company", stripe_subscription_id: sub.id, fields: [], reason: "missing_row" });
      continue;
    }

    // ---- member (B2C) ----
    const priceId = sub.items?.data?.[0]?.price?.id ?? null;
    if (live && !isProPrice(priceId)) {
      // The sync refuses to grant on it anyway; this is a Stripe-side misconfig
      // (e.g. the Customer Portal offering another price).
      plan.orphans.push({ kind: "unexpected_price", stripe_subscription_id: sub.id, stripe_customer_id: cust, detail: `price ${priceId ?? "none"}` });
      continue;
    }
    const metaUser = sub.metadata?.user_id || null;
    const row = memberBySub.get(sub.id);
    if (row) {
      if (metaUser && metaUser !== row.user_id) {
        plan.orphans.push({ kind: "member_mismatch", stripe_subscription_id: sub.id, user_id: row.user_id, detail: `metadata user ${metaUser}` });
        continue;
      }
      const fields = memberDrift(sub, row);
      if (fields.length) plan.syncs.push({ path: "member", stripe_subscription_id: sub.id, fields, reason: "drift" });
      else plan.inSync += 1;
      continue;
    }
    if (!live) continue;
    const userId = metaUser ?? (cust ? userByCustomer.get(cust) ?? null : null);
    if (!userId) {
      plan.orphans.push({ kind: "unmapped_member_subscription", stripe_subscription_id: sub.id, stripe_customer_id: cust });
      continue;
    }
    const current = memberByUser.get(userId);
    if (current?.stripe_subscription_id && liveInStripe.has(current.stripe_subscription_id)) {
      // Two live Pro subscriptions for one member: they are being billed twice.
      plan.orphans.push({
        kind: "duplicate_live_subscription",
        stripe_subscription_id: sub.id,
        stripe_customer_id: cust,
        user_id: userId,
        detail: `row is on ${current.stripe_subscription_id}`,
      });
      continue;
    }
    plan.syncs.push({ path: "member", stripe_subscription_id: sub.id, fields: [], reason: "missing_row" });
  }

  // ---- DB side: rows that still look live but Stripe didn't list ----
  for (const r of input.memberRows) {
    if (!isLive(r.status)) continue;
    if (!r.stripe_subscription_id) {
      plan.orphans.push({ kind: "row_without_subscription_id", stripe_subscription_id: null, user_id: r.user_id });
      continue;
    }
    if (!listed.has(r.stripe_subscription_id)) plan.toRetrieve.push({ path: "member", stripe_subscription_id: r.stripe_subscription_id });
  }
  for (const r of input.companyRows) {
    if (!r.stripe_subscription_id || !isLive(r.status)) continue; // comp / pending rows have no Stripe sub
    if (!listed.has(r.stripe_subscription_id)) plan.toRetrieve.push({ path: "company", stripe_subscription_id: r.stripe_subscription_id });
  }

  return plan;
}

// ---------------------------------------------------------------------------
// I/O
// ---------------------------------------------------------------------------

export type ReconcileReport = {
  dryRun: boolean;
  stripeSubscriptions: number;
  inSync: number;
  /** Drift fixed by a sync this run (always empty on a dry run). */
  synced: SyncAction[];
  /** Dry run only: the syncs a real run would apply. */
  wouldSync: SyncAction[];
  orphans: Orphan[];
  errors: Array<{ stripe_subscription_id: string; cause: string }>;
};

function isResourceMissing(err: unknown): boolean {
  const e = err as { code?: string; statusCode?: number } | null;
  return e?.code === "resource_missing" || e?.statusCode === 404;
}

async function loadDb() {
  const admin = createAdminClient();
  const [memberRows, companyRows, billingCustomers] = await Promise.all([
    fetchAllRows<B2cRow>((from, to) =>
      admin
        .from("subscriptions")
        .select("user_id, status, price_id, stripe_subscription_id, current_period_end, trial_end, cancel_at_period_end")
        .eq("source", "stripe")
        .order("user_id", { ascending: true })
        .range(from, to)
    ),
    fetchAllRows<CompanyRow>((from, to) =>
      admin
        .from("company_subscriptions")
        .select("company_id, status, stripe_subscription_id, stripe_customer_id, current_period_end, cancel_at_period_end")
        .order("company_id", { ascending: true })
        .range(from, to)
    ),
    fetchAllRows<BillingCustomerRow>((from, to) =>
      admin
        .from("billing_customers")
        .select("user_id, stripe_customer_id")
        .not("stripe_customer_id", "is", null)
        .order("user_id", { ascending: true })
        .range(from, to)
    ),
  ]);
  return { memberRows, companyRows, billingCustomers };
}

/** Apply one sync on the subscription as Stripe holds it NOW (re-fetched), the
 *  same rule as the webhook (M1), so a webhook landing mid-run can't be undone. */
async function applySync(stripe: Stripe, action: SyncAction): Promise<{ ok: boolean; reason?: string }> {
  const fresh = await stripe.subscriptions.retrieve(action.stripe_subscription_id);
  return action.path === "company" ? syncCompanySubscriptionFromStripe(fresh) : syncSubscriptionFromStripe(fresh);
}

export async function runReconciliation(opts: { dryRun: boolean }): Promise<ReconcileReport> {
  const stripe = getStripe();

  const stripeSubs: Stripe.Subscription[] = [];
  for await (const sub of stripe.subscriptions.list({ limit: 100 })) stripeSubs.push(sub);

  const db = await loadDb();
  const plan = planReconciliation({ stripeSubs, ...db });

  const report: ReconcileReport = {
    dryRun: opts.dryRun,
    stripeSubscriptions: stripeSubs.length,
    inSync: plan.inSync,
    synced: [],
    wouldSync: [],
    orphans: [...plan.orphans],
    errors: [],
  };

  // Rows Stripe didn't list as live: a missed `deleted` (still retrievable, as
  // 'canceled') is drift to fix; a 404 means our row points at nothing.
  const memberBySub = new Map(db.memberRows.map((r) => [r.stripe_subscription_id, r]));
  const companyBySub = new Map(db.companyRows.map((r) => [r.stripe_subscription_id, r]));
  const syncs = [...plan.syncs];
  for (const t of plan.toRetrieve) {
    try {
      const sub = await stripe.subscriptions.retrieve(t.stripe_subscription_id);
      const fields =
        t.path === "member"
          ? memberDrift(sub, memberBySub.get(t.stripe_subscription_id)!)
          : companyDrift(sub, companyBySub.get(t.stripe_subscription_id)!);
      if (fields.length) syncs.push({ path: t.path, stripe_subscription_id: sub.id, fields, reason: "drift" });
      else report.inSync += 1;
    } catch (err) {
      if (isResourceMissing(err)) {
        const m = t.path === "member" ? memberBySub.get(t.stripe_subscription_id) : undefined;
        const c = t.path === "company" ? companyBySub.get(t.stripe_subscription_id) : undefined;
        report.orphans.push({
          kind: "missing_in_stripe",
          stripe_subscription_id: t.stripe_subscription_id,
          user_id: m?.user_id ?? null,
          company_id: c?.company_id ?? null,
        });
      } else {
        report.errors.push({ stripe_subscription_id: t.stripe_subscription_id, cause: String(err).slice(0, 300) });
      }
    }
  }

  for (const action of syncs) {
    if (opts.dryRun) {
      report.wouldSync.push(action);
      continue;
    }
    try {
      const res = await applySync(stripe, action);
      if (res.ok) report.synced.push(action);
      else report.orphans.push({ kind: "sync_declined", stripe_subscription_id: action.stripe_subscription_id, detail: res.reason });
    } catch (err) {
      report.errors.push({ stripe_subscription_id: action.stripe_subscription_id, cause: String(err).slice(0, 300) });
    }
  }

  return report;
}
