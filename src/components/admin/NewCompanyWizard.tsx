"use client";

import { useActionState, useState } from "react";
import { createCompanyWithHr } from "@/lib/actions/companyAdmin";
import { initialRoutineState } from "@/lib/actions/routineState";
import { BrandColourFields } from "@/components/brand/BrandColourFields";

// NEXT_PUBLIC_* is inlined at build, so the live URL preview needs no round-trip.
const ROOT_DOMAIN = process.env.NEXT_PUBLIC_APP_ROOT_DOMAIN || "neverthrowinthetowel.uk";

// Mirror of the server-side SLUG rule (companyAdmin.ts) so the preview matches
// what will actually be created.
function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63);
}

/**
 * The stateful fields. Kept as a child so the parent can reset the whole form
 * after a successful create by remounting it with a fresh `key` -- the
 * idiomatic reset (no setState-in-effect). Name drives the slug + live URL
 * preview until the admin edits the slug directly.
 */
function WizardFields({ defaultPrimaryColor }: { defaultPrimaryColor: string }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const effectiveSlug = slugEdited ? slug : slugify(name);

  return (
    <>
      <label className="block text-sm">
        Company name
        <input
          name="name"
          type="text"
          required
          maxLength={120}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2"
        />
      </label>

      <div className="block text-sm">
        Portal address
        {/* Phones stack the long root-domain suffix under the slug: side by side
            it alone is ~200px and would crush (or overflow) the input. */}
        <div className="mt-1 flex flex-col border border-rule-border sm:flex-row sm:items-center">
          <input
            name="slug"
            type="text"
            required
            maxLength={63}
            pattern="[a-z0-9]([a-z0-9\-]*[a-z0-9])?"
            value={effectiveSlug}
            onChange={(e) => {
              setSlug(slugify(e.target.value));
              setSlugEdited(true);
            }}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            className="w-full min-w-0 bg-transparent px-3 py-2"
            aria-label="Portal subdomain"
          />
          <span className="px-3 pb-2 text-sm text-muted [overflow-wrap:anywhere] sm:whitespace-nowrap sm:pb-0">.{ROOT_DOMAIN}</span>
        </div>
        <span className="mt-1 block text-xs text-muted">
          {effectiveSlug ? (
            <>
              Portal will be live at{" "}
              <code className="font-semibold text-foreground [overflow-wrap:anywhere]">
                {effectiveSlug}.{ROOT_DOMAIN}
              </code>
            </>
          ) : (
            "Auto-filled from the company name; edit if you like."
          )}
        </span>
      </div>

      <fieldset className="space-y-3 border-t border-rule-hairline pt-3">
        <legend className="text-xs font-semibold text-muted">First HR admin</legend>
        <div className="flex flex-col gap-3 sm:flex-row">
          <label className="block flex-1 text-sm">
            Name
            <input name="hrName" type="text" required maxLength={80} autoCapitalize="words" className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2" />
          </label>
          <label className="block flex-1 text-sm">
            Email
            <input name="hrEmail" type="email" required autoCapitalize="none" spellCheck={false} className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2" />
          </label>
        </div>
        <p className="text-xs text-muted">They&apos;ll get an email invite to set a password and land in their Workspace.</p>
      </fieldset>

      <BrandColourFields initialPrimary={null} initialAccent={null} defaultPrimaryColor={defaultPrimaryColor} />

      <details className="text-sm">
        <summary className="cursor-pointer text-xs font-semibold text-muted">Support contact (optional)</summary>
        <div className="mt-3 space-y-3">
          <label className="block text-sm">
            Name
            <input name="supportContactName" type="text" maxLength={120} autoCapitalize="words" className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2" />
          </label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <label className="block flex-1 text-sm">
              Email
              <input name="supportContactEmail" type="email" autoCapitalize="none" spellCheck={false} className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2" />
            </label>
            <label className="block flex-1 text-sm">
              Phone
              <input name="supportContactPhone" type="tel" maxLength={40} className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2" />
            </label>
          </div>
        </div>
      </details>
    </>
  );
}

/**
 * The self-serve "New Company" wizard: type a name and the portal address +
 * live URL preview fill themselves in; enter the first HR admin; submit creates
 * the company AND sends the HR invite in one step (createCompanyWithHr). No
 * DNS, no engineering -- the wildcard subdomain resolves the moment the row
 * exists.
 */
export function NewCompanyWizard({ defaultPrimaryColor }: { defaultPrimaryColor: string }) {
  const [state, formAction, isPending] = useActionState(createCompanyWithHr, initialRoutineState);
  // On success the message is unique per company (name + URL); using it as the
  // fields' key remounts them cleared, without a setState-in-effect reset.
  const fieldsKey = state.status === "success" ? state.message : "new-company-form";

  return (
    <form action={formAction} className="space-y-4 border border-rule-hairline p-5">
      <div>
        <h2 className="text-sm font-semibold">New company</h2>
        <p className="mt-1 text-xs text-muted">
          Creates a live, branded portal and invites the first HR admin — no DNS or setup needed.
        </p>
      </div>

      <WizardFields key={fieldsKey} defaultPrimaryColor={defaultPrimaryColor} />

      {state.status === "error" && <p className="text-sm text-brand-accent-deep">{state.message}</p>}
      {state.status === "success" && <p className="text-sm font-medium text-foreground">{state.message}</p>}

      <button
        type="submit"
        disabled={isPending}
        className="w-full bg-brand-accent px-4 py-2 pointer-coarse:py-3 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:opacity-50 sm:w-auto"
      >
        {isPending ? "Creating…" : "Create company & invite HR"}
      </button>
    </form>
  );
}
