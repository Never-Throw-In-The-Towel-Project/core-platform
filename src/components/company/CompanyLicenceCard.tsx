import { getCompanyLicence } from "@/lib/billing/companyBilling";
import type { CompanySubscription } from "@/types/database";

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
}

const FULL_STATUSES = new Set(["active", "trialing", "comp"]);

function inGrace(lic: CompanySubscription): boolean {
  if (lic.status === "canceled" && lic.current_period_end && Date.parse(lic.current_period_end) > Date.now()) {
    return true;
  }
  return Boolean(lic.grace_until && Date.parse(lic.grace_until) > Date.now());
}

/**
 * Workspace › Settings read-only licence status for an hr_admin (Phase 2 B5).
 * Access is HQ/employer-managed, so there's nothing to change here — just a clear
 * statement of whether the organisation's NTITT licence is active, with a date and
 * a "contact NTITT" nudge when it needs attention. Read via the service-role
 * client scoped to the caller's own company_id, same as the rest of this page.
 */
export async function CompanyLicenceCard({ companyId }: { companyId: string }) {
  const lic = await getCompanyLicence(companyId);
  const active = lic ? FULL_STATUSES.has(lic.status) : false;
  const grace = lic ? !active && inGrace(lic) : false;

  let heading: string;
  let body: string;
  let warn: boolean;

  if (!lic || (!active && !grace)) {
    heading = "No active licence";
    body =
      "Your organisation doesn't currently have an active NTITT licence, so your team is on the free plan. Please contact the NTITT team to set it up.";
    warn = true;
  } else if (grace) {
    const until = fmtDate(lic!.grace_until) || fmtDate(lic!.current_period_end);
    const paymentIssue = lic!.status === "past_due" || lic!.status === "unpaid";
    heading = paymentIssue ? "Payment needs attention" : "Licence ending soon";
    body = paymentIssue
      ? `There's a problem with your organisation's latest payment. Your team keeps full access${
          until ? ` until ${until}` : ""
        } while it's sorted — please check with your accounts team or contact NTITT.`
      : `Your organisation's NTITT licence is winding down. Your team keeps full access${
          until ? ` until ${until}` : ""
        } — please contact the NTITT team if this isn't expected.`;
    warn = true;
  } else {
    heading = "Licence active";
    const when =
      lic!.cancel_at_period_end && lic!.current_period_end
        ? ` Ends on ${fmtDate(lic!.current_period_end)}.`
        : lic!.current_period_end
          ? ` Renews on ${fmtDate(lic!.current_period_end)}.`
          : "";
    const seats = lic!.seats ? `, covered for ${lic!.seats} ${lic!.seats === 1 ? "seat" : "seats"}` : "";
    body = `Your whole team has full NTITT access${seats}.${when}`;
    warn = false;
  }

  return (
    <section className="mt-12">
      <h2 className="border-b-2 border-foreground pb-2 text-[11px] font-extrabold uppercase tracking-[0.16em]">
        Licence
      </h2>
      <div className={`mt-4 border p-4 ${warn ? "border-brand-accent bg-brand-accent/[0.06]" : "border-rule-hairline"}`}>
        <p className="text-sm font-semibold">{heading}</p>
        <p className="mt-1 text-sm text-muted">{body}</p>
        <p className="mt-3 text-xs text-muted">
          Your NTITT licence is managed by the NTITT team — there&apos;s nothing to set up here.
        </p>
      </div>
    </section>
  );
}
