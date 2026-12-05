import Link from "next/link";
import { notFound } from "next/navigation";
import { requireNtittAdmin } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_SKIN } from "@/lib/app/skin";
import { EditCompanyForm, type EditableCompany } from "@/components/admin/EditCompanyForm";
import { CompanyBillingPanel } from "@/components/admin/CompanyBillingPanel";

const ROOT_DOMAIN = process.env.NEXT_PUBLIC_APP_ROOT_DOMAIN || "neverthrowinthetowel.uk";

/**
 * Control Tower › Companies › edit one company. ntitt_admin only (the /admin
 * layout guards; re-asserted here). Editing is branding/copy/support only --
 * the slug (portal identity) is read-only.
 */
export default async function EditCompanyPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ billing?: string }>;
}) {
  await requireNtittAdmin();
  const [{ id }, { billing }] = await Promise.all([params, searchParams]);

  let company: EditableCompany | null = null;
  try {
    // Service-role client, not the session client: the edit form needs the
    // support_contact_* columns, and 20260810020000_restrict_company_contact_columns
    // revoked SELECT on those from `authenticated` (they're first-aider/Anthony
    // PII). A session-client select of them fails with permission-denied ->
    // data null -> notFound(), which 404'd every company's edit page. This page
    // is requireNtittAdmin()-guarded (above) + behind the /admin layout, and
    // support-contact PII is exactly what the admin edits here, so the
    // service-role read is the correct one -- same reasoning as support.ts.
    const supabase = createAdminClient();
    const { data } = await supabase
      .from("companies")
      .select(
        "id, name, slug, welcome_copy, support_contact_name, support_contact_email, support_contact_phone, primary_color, accent_color"
      )
      .eq("id", id)
      .maybeSingle();
    company = data;
  } catch {
    company = null;
  }
  if (!company) notFound();

  return (
    <main className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
      <Link
        href="/admin/companies"
        className="-my-2 inline-block py-2 text-[11px] font-extrabold uppercase tracking-[0.16em] text-brand-accent-deep hover:underline"
      >
        ← All companies
      </Link>
      <h1 className="mt-4 text-2xl font-extrabold tracking-tight [overflow-wrap:anywhere]">{company.name}</h1>
      <p className="mt-1 text-sm text-muted [overflow-wrap:anywhere]">
        Portal: {company.slug}.{ROOT_DOMAIN}
      </p>

      <div className="mt-8">
        <EditCompanyForm company={company} defaultPrimaryColor={DEFAULT_SKIN} />
      </div>

      <CompanyBillingPanel companyId={company.id} notice={billing} />
    </main>
  );
}
