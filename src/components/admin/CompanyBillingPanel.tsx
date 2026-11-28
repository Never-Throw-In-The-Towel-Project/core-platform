import { getCompanyLicence } from "@/lib/billing/companyBilling";
import { grantComplimentaryAccess, revokeCompanyAccess } from "@/lib/actions/companyBilling";
import type { CompanySubscription } from "@/types/database";

function gbp(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}

const FULL_STATUSES = new Set(["active", "trialing", "comp"]);

function hasLiveAccess(lic: CompanySubscription): boolean {
  if (FULL_STATUSES.has(lic.status)) return true;
  return Boolean(lic.grace_until && Date.parse(lic.grace_until) > Date.now());
}

function statusLine(lic: CompanySubscription): string {
  if (lic.status === "comp") return "Complimentary — employees have full access.";
  if (lic.status === "active") return "Active (paid) — employees have full access.";
  if (lic.status === "trialing") return "Trialing — employees have full access.";
  if (hasLiveAccess(lic)) return "Lapsed, in grace — employees keep access until the grace window ends.";
  return "No active licence — employees are on Freemium.";
}

const LABEL = "block text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted";
const INPUT = "mt-1 w-full border border-rule-border bg-transparent px-3 py-2 text-sm";
const PRIMARY = "bg-brand-accent px-4 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground";
const SECONDARY = "border border-rule-border px-3 py-2 text-xs font-semibold hover:bg-foreground/[0.03]";

/**
 * Admin Centre › Companies › Licence & billing (Phase 2 B2B — B3). ntitt_admin
 * only (the page is requireNtittAdmin-guarded). HQ grants/updates a company's
 * complimentary access and records its commercial terms, or revokes access. Live
 * Stripe billing (invoice/card) + the read-only HR card arrive in B4.
 */
export async function CompanyBillingPanel({ companyId }: { companyId: string }) {
  const lic = await getCompanyLicence(companyId);
  const live = lic ? hasLiveAccess(lic) : false;

  return (
    <section className="mt-10 border border-rule-border p-6">
      <h2 className="text-sm font-extrabold">Licence &amp; billing</h2>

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

      <form action={grantComplimentaryAccess} className="mt-6 space-y-4">
        <input type="hidden" name="companyId" value={companyId} />
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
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
          <label className="block">
            <span className={LABEL}>Collection method</span>
            <select className={INPUT} name="collectionMethod" defaultValue={lic?.collection_method ?? "invoice"}>
              <option value="invoice">Invoice</option>
              <option value="card">Card</option>
            </select>
          </label>
        </div>
        <button type="submit" className={PRIMARY}>
          {live ? "Update licence (complimentary)" : "Grant complimentary access"}
        </button>
      </form>

      {live && (
        <form action={revokeCompanyAccess} className="mt-4 border-t border-rule-hairline pt-4">
          <input type="hidden" name="companyId" value={companyId} />
          <button type="submit" className={SECONDARY}>
            Revoke access (→ Freemium)
          </button>
        </form>
      )}

      <p className="mt-6 text-xs text-muted">
        B3 grants complimentary access and records the terms. Paid billing (invoice / card via Stripe) and the
        read-only HR view land in B4.
      </p>
    </section>
  );
}
