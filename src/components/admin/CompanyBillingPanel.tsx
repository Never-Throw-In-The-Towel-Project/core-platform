import { getCompanyLicence } from "@/lib/billing/companyBilling";
import {
  grantComplimentaryAccess,
  activateInvoiceAccess,
  startCardCheckout,
  revokeCompanyAccess,
} from "@/lib/actions/companyBilling";
import type { CompanySubscription } from "@/types/database";

function gbp(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

const FULL_STATUSES = new Set(["active", "trialing", "comp"]);

function hasLiveAccess(lic: CompanySubscription): boolean {
  if (FULL_STATUSES.has(lic.status)) return true;
  if (lic.status === "canceled" && lic.current_period_end && Date.parse(lic.current_period_end) > Date.now()) {
    return true;
  }
  return Boolean(lic.grace_until && Date.parse(lic.grace_until) > Date.now());
}

function statusLine(lic: CompanySubscription): string {
  if (lic.status === "comp") return "Complimentary — employees have full access.";
  if (lic.status === "active") {
    return lic.cancel_at_period_end
      ? "Active (paid) — cancels at period end; employees keep access until then."
      : "Active (paid) — employees have full access.";
  }
  if (lic.status === "trialing") return "Trialing — employees have full access.";
  if (lic.status === "incomplete") return "Awaiting first payment (card checkout not completed yet).";
  if (hasLiveAccess(lic)) return "Lapsed, in grace — employees keep access until the grace window ends.";
  return "No active licence — employees are on Freemium.";
}

const BILLING_NOTICE: Record<string, string> = {
  success: "Card checkout completed — the licence activates once Stripe confirms the payment (a few seconds).",
  cancelled: "Card checkout was cancelled — no subscription was created.",
  unavailable: "Billing isn't available right now (check Stripe config / the company's details).",
};

const LABEL = "block text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted";
const INPUT = "mt-1 w-full border border-rule-border bg-transparent px-3 py-2 text-sm";
const PRIMARY = "bg-brand-accent px-4 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground";
const SECONDARY = "border border-rule-border px-3 py-2 text-xs font-semibold hover:bg-foreground/[0.03]";

/**
 * Admin Centre › Companies › Licence & billing (Phase 2 B2B). ntitt_admin only
 * (the page is requireNtittAdmin-guarded). HQ records the terms, then grants
 * complimentary access OR activates a paid licence (invoice / card via Stripe), or
 * revokes. The webhook keeps the status synced after activation.
 */
export async function CompanyBillingPanel({ companyId, notice }: { companyId: string; notice?: string }) {
  const lic = await getCompanyLicence(companyId);
  const live = lic ? hasLiveAccess(lic) : false;
  const noticeText = notice ? BILLING_NOTICE[notice] : undefined;

  return (
    <section className="mt-10 border border-rule-border p-6">
      <h2 className="text-sm font-extrabold">Licence &amp; billing</h2>

      {noticeText && (
        <p role="status" className="mt-3 border border-brand-accent bg-brand-accent/[0.06] p-3 text-xs">
          {noticeText}
        </p>
      )}

      <p className="mt-2 text-sm text-muted">{lic ? statusLine(lic) : "No licence yet — employees are on Freemium."}</p>

      {lic && (
        <dl className="mt-4 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className={LABEL}>Status</dt>
            <dd className="mt-1 font-semibold">{lic.status}</dd>
          </div>
          <div>
            <dt className={LABEL}>Seats</dt>
            <dd className="mt-1 font-semibold">{lic.seats}</dd>
          </div>
          <div>
            <dt className={LABEL}>Per head</dt>
            <dd className="mt-1 font-semibold">
              {gbp(lic.per_head_price_pence)}/{lic.interval === "year" ? "yr" : "mo"}
            </dd>
          </div>
          <div>
            <dt className={LABEL}>Method</dt>
            <dd className="mt-1 font-semibold">{lic.collection_method}</dd>
          </div>
        </dl>
      )}

      <form className="mt-6 space-y-4">
        <input type="hidden" name="companyId" value={companyId} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <label className="block">
            <span className={LABEL}>Seats (agreed headcount)</span>
            <input className={INPUT} type="number" name="seats" min={1} step={1} defaultValue={lic?.seats ?? 1} required />
          </label>
          <label className="block">
            <span className={LABEL}>Per-head price (£)</span>
            <input
              className={INPUT}
              type="number"
              name="perHeadPricePounds"
              min={0}
              step="0.01"
              defaultValue={lic ? (lic.per_head_price_pence / 100).toFixed(2) : "0.00"}
              required
            />
          </label>
          <label className="block">
            <span className={LABEL}>Billing interval</span>
            <select className={INPUT} name="interval" defaultValue={lic?.interval ?? "month"}>
              <option value="month">Monthly</option>
              <option value="year">Annual</option>
            </select>
          </label>
        </div>
        {/* One form, three submit paths. Invoice bills via Stripe send-invoice;
            Card opens a Stripe Checkout to send to the company; Complimentary is a
            free grant with no Stripe. */}
        <div className="flex flex-wrap gap-2">
          <button type="submit" formAction={activateInvoiceAccess} className={PRIMARY}>
            Activate — invoice
          </button>
          <button type="submit" formAction={startCardCheckout} className={PRIMARY}>
            Activate — card (Checkout)
          </button>
          <button type="submit" formAction={grantComplimentaryAccess} className={SECONDARY}>
            Grant complimentary
          </button>
        </div>
      </form>

      {live && (
        <form action={revokeCompanyAccess} className="mt-4 border-t border-rule-hairline pt-4">
          <input type="hidden" name="companyId" value={companyId} />
          <button type="submit" className={SECONDARY}>
            Cancel licence (paid → at period end; comp → now)
          </button>
        </form>
      )}
    </section>
  );
}
