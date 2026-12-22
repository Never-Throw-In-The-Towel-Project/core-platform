import { getCompanyLicence } from "@/lib/billing/companyBilling";
import { revokeCompanyAccess } from "@/lib/actions/companyBilling";
import { CompanyBillingForm } from "@/components/admin/CompanyBillingForm";
import type { CompanySubscription } from "@/types/database";

function gbp(pence: number): string {
  return `£${(pence / 100).toFixed(2)}`;
}
function fmtDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

const FULL_STATUSES = new Set(["active", "trialing", "comp"]);

/** Whether an ISO timestamp is still in the future. Kept as a helper so the
 *  impure now() read stays out of the component's render body (react-hooks/purity). */
function isFuture(iso: string | null): boolean {
  return Boolean(iso && Date.parse(iso) > Date.now());
}

function hasLiveAccess(lic: CompanySubscription): boolean {
  if (FULL_STATUSES.has(lic.status)) return true;
  if (lic.status === "canceled" && isFuture(lic.current_period_end)) return true;
  return isFuture(lic.grace_until);
}

type Tone = "ok" | "warn" | "off";

function badgeFor(lic: CompanySubscription | null): { label: string; tone: Tone } {
  if (!lic) return { label: "Freemium", tone: "off" };
  if (lic.status === "comp") return { label: "Complimentary", tone: "ok" };
  if (lic.status === "active") return lic.cancel_at_period_end ? { label: "Active · ending", tone: "warn" } : { label: "Active", tone: "ok" };
  if (lic.status === "trialing") return { label: "Trialing", tone: "ok" };
  if (lic.status === "incomplete") return { label: "Awaiting payment", tone: "warn" };
  if (hasLiveAccess(lic)) return { label: "In grace", tone: "warn" };
  return { label: "Freemium", tone: "off" };
}

function statusLine(lic: CompanySubscription): string {
  if (lic.status === "comp") return "Complimentary grant — employees have full access, with no charge.";
  if (lic.status === "active") {
    return lic.cancel_at_period_end
      ? "Paid licence, cancelling at period end — employees keep access until then."
      : "Paid licence, active — employees have full access.";
  }
  if (lic.status === "trialing") return "Trialing — employees have full access.";
  if (lic.status === "incomplete") return "Awaiting the first card payment — the card Checkout hasn't completed yet.";
  if (hasLiveAccess(lic)) return "Lapsed, in grace — employees keep access until the grace window ends.";
  return "No active licence — employees are on Freemium.";
}

const BILLING_NOTICE: Record<string, string> = {
  success: "Card checkout completed — the licence activates once Stripe confirms the payment (a few seconds).",
  cancelled: "Card checkout was cancelled — no subscription was created.",
  unavailable: "Billing isn't available right now (check Stripe config / the company's details).",
  comp_granted: "Complimentary access granted. The company has no active Stripe subscription.",
  comp_failed:
    "Complimentary access wasn't granted. If the company has a paid licence, it may still be billing. Check the terms and try again.",
  revoke_failed: "Couldn't cancel the licence with Stripe just now — nothing was changed. Please try again in a moment.",
};

const LABEL = "block text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted";

function StatusBadge({ label, tone }: { label: string; tone: Tone }) {
  const text = tone === "ok" ? "text-success" : tone === "warn" ? "text-brand-accent-deep" : "text-muted";
  const dot = tone === "ok" ? "bg-success" : tone === "warn" ? "bg-brand-accent-vivid" : "bg-inactive";
  return (
    <span className={`inline-flex items-center gap-2 whitespace-nowrap text-[11px] font-extrabold uppercase tracking-[0.14em] ${text}`}>
      <span className={`h-2 w-2 ${dot}`} aria-hidden />
      {label}
    </span>
  );
}

function Field({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <dt className={LABEL}>{label}</dt>
      <dd className="mt-1 font-semibold [overflow-wrap:anywhere]">{value}</dd>
    </div>
  );
}

/**
 * Admin Centre › Companies › Licence & billing (Phase 2 B2B). ntitt_admin only
 * (the page is requireNtittAdmin-guarded). Shows the current licence at a glance
 * (status badge + terms), then the activation form (CompanyBillingForm) and a
 * cancel action. The webhook keeps the status synced after activation.
 */
export async function CompanyBillingPanel({ companyId, notice }: { companyId: string; notice?: string }) {
  const lic = await getCompanyLicence(companyId);
  const live = lic ? hasLiveAccess(lic) : false;
  const badge = badgeFor(lic);
  const noticeText = notice ? BILLING_NOTICE[notice] : undefined;
  const intervalSuffix = lic?.interval === "year" ? "yr" : "mo";

  return (
    <section className="mt-10 border border-rule-border p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 className="text-sm font-extrabold">Licence &amp; billing</h2>
        <StatusBadge label={badge.label} tone={badge.tone} />
      </div>

      {noticeText && (
        <p role="status" className="mt-3 border border-brand-accent bg-brand-accent/[0.06] p-3 text-xs">
          {noticeText}
        </p>
      )}

      <p className="mt-3 text-sm text-muted">{lic ? statusLine(lic) : "No active licence — employees are on Freemium."}</p>

      {lic && (
        <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-4">
          <Field label="Seats" value={String(lic.seats)} />
          <Field label="Per head" value={`${gbp(lic.per_head_price_pence)}/${intervalSuffix}`} />
          {lic.per_head_price_pence > 0 && (
            <Field label="Total" value={`${gbp(lic.seats * lic.per_head_price_pence)}/${intervalSuffix}`} />
          )}
          <Field label="Method" value={lic.collection_method} />
          {lic.current_period_end && (
            <Field label={lic.cancel_at_period_end ? "Ends" : "Renews"} value={fmtDate(lic.current_period_end)} />
          )}
          {isFuture(lic.grace_until) && <Field label="Grace until" value={fmtDate(lic.grace_until)} />}
        </dl>
      )}

      <CompanyBillingForm
        companyId={companyId}
        defaults={{
          seats: lic?.seats ?? 1,
          pounds: lic ? (lic.per_head_price_pence / 100).toFixed(2) : "0.00",
          interval: lic?.interval ?? "month",
        }}
      />

      {live && (
        <form action={revokeCompanyAccess} className="mt-6 border-t border-rule-hairline pt-4">
          <input type="hidden" name="companyId" value={companyId} />
          <button type="submit" className="-my-2 py-2 text-xs font-semibold text-brand-accent-deep hover:underline">
            Cancel this company&apos;s licence
          </button>
          <p className="mt-1 text-xs text-muted">
            Paid licences cancel at the end of the current period; complimentary grants end immediately. Employees keep
            their account and data, and move to Freemium.
          </p>
        </form>
      )}
    </section>
  );
}
