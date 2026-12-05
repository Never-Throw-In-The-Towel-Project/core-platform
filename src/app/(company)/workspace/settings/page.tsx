import { requireHrAdmin, verifySession } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_SKIN } from "@/lib/app/skin";
import { AccountSettingsCard } from "@/components/settings/AccountSettingsCard";
import { MyCompanyForm, type MyCompany } from "@/components/company/MyCompanyForm";
import { CompanyLicenceCard } from "@/components/company/CompanyLicenceCard";
import { PhoneForm } from "@/components/settings/PhoneForm";
import { formatPhoneForDisplay } from "@/lib/phone/normalize";

/**
 * Workspace › Settings, for the HR admin: their own account (display name), and
 * their company's member-facing settings -- welcome copy, support-contact
 * routing and brand colours. requireHrAdmin() gates it (the (company) layout
 * also guards the whole group).
 *
 * The company is read through the SERVICE-ROLE client, not the session client:
 * migration 20260810020000_restrict_company_contact_columns revoked SELECT on
 * the support_contact_* columns from `authenticated` (they're first-aider PII),
 * so a session-client read of them fails -- exactly as the ntitt_admin edit
 * page already does. The read is scoped to the caller's own company_id, so it
 * only ever returns this HR admin's company.
 */
export default async function WorkspaceSettingsPage() {
  const profile = await requireHrAdmin();
  const session = await verifySession();

  let company: MyCompany | null = null;
  try {
    const admin = createAdminClient();
    const { data } = await admin
      .from("companies")
      .select(
        "welcome_copy, support_contact_name, support_contact_email, support_contact_phone, primary_color, accent_color"
      )
      .eq("id", profile.company_id)
      .maybeSingle();
    company = data;
  } catch {
    company = null;
  }

  return (
    <main className="mx-auto max-w-2xl px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-extrabold tracking-tight">Settings</h1>
      <p className="mt-1 text-sm text-muted">Your account and your company&apos;s member-facing settings.</p>

      <div className="mt-8">
        <AccountSettingsCard displayName={profile.display_name} email={session.email} showReminderLink />
      </div>
      <div className="mt-4">
        <PhoneForm currentPhone={profile.phone ? formatPhoneForDisplay(profile.phone) : null} />
      </div>

      <CompanyLicenceCard companyId={profile.company_id} />

      <section className="mt-12">
        <h2 className="border-b-2 border-foreground pb-2 text-[11px] font-extrabold uppercase tracking-[0.16em]">
          Your company
        </h2>
        <p className="mt-3 text-sm text-muted">
          Your company&apos;s name and portal address are set by NTITT and can&apos;t be changed here.
        </p>
        <div className="mt-4">
          {company ? (
            <MyCompanyForm company={company} defaultPrimaryColor={DEFAULT_SKIN} />
          ) : (
            <p className="border border-rule-hairline p-4 text-sm text-muted">
              We couldn&apos;t load your company&apos;s settings just now. Please refresh, or contact NTITT
              support if this keeps happening.
            </p>
          )}
        </div>
      </section>
    </main>
  );
}
