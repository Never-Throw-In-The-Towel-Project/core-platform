import Link from "next/link";
import { getProfile, verifySession } from "@/lib/auth/dal";
import { getPushSubscriptionStatus } from "@/lib/actions/pushSubscription";
import { AccountSettingsCard } from "@/components/settings/AccountSettingsCard";
import { IdentityForm } from "@/components/settings/IdentityForm";
import { TimezoneForm } from "@/components/settings/TimezoneForm";
import { NotificationTimesForm } from "@/components/settings/NotificationTimesForm";
import { PushNotificationToggle } from "@/components/settings/PushNotificationToggle";
import { DeleteAccountForm } from "@/components/settings/DeleteAccountForm";
import { GuidelinesList } from "@/components/community/GuidelinesList";
import { BillingSection } from "@/components/settings/BillingSection";
import { PhoneForm } from "@/components/settings/PhoneForm";
import { formatPhoneForDisplay } from "@/lib/phone/normalize";

// The ?billing= banner the billing actions redirect back with (startTrial →
// trial; createCheckout → success/cancelled/unavailable; portal → unavailable).
// Entitlement is granted by the Stripe webhook, so after `success` the plan may
// take a few seconds to reflect — the copy says so rather than promising it's live.
const BILLING_NOTICES: Record<string, { tone: "ok" | "info"; text: string }> = {
  trial: {
    tone: "ok",
    text: "Your free trial has started — you've got full access. Add a card before it ends to keep Pro.",
  },
  success: {
    tone: "ok",
    text: "Payment received — we're setting up your Pro access now. It can take a few seconds to show here.",
  },
  cancelled: {
    tone: "info",
    text: "Checkout cancelled — no charge was made. You can go Pro whenever you're ready.",
  },
  unavailable: {
    tone: "info",
    text: "Billing isn't available right now. Please try again in a moment.",
  },
};

function BillingNotice({ billing }: { billing?: string }) {
  const notice = billing ? BILLING_NOTICES[billing] : undefined;
  if (!notice) return null;
  const tone =
    notice.tone === "ok" ? "border border-brand-accent bg-brand-accent/[0.06]" : "border border-rule-border";
  return (
    <div role="status" className={`mt-6 ${tone} p-4 text-sm`}>
      {notice.text}
    </div>
  );
}

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ billing?: string }>;
}) {
  // getProfile and getPushSubscriptionStatus are independent reads; verifySession
  // is cache()-shared with getProfile, so it's effectively free.
  const [profile, pushSubscribed, session, { billing }] = await Promise.all([
    getProfile(),
    getPushSubscriptionStatus(),
    verifySession(),
    searchParams,
  ]);

  return (
    // Dark "ink" surface, matching the Today board (full-width wrapper carries
    // the scope + ground paint; the <main> stays the centered column).
    <div data-surface="ink" className="min-h-full bg-background text-foreground">
    <main className="mx-auto max-w-xl px-6 py-12">
      <h1 className="text-3xl font-extrabold tracking-tight">Settings</h1>

      <BillingNotice billing={billing} />

      <div className="mt-8">
        <AccountSettingsCard heading="Account" displayName={profile.display_name} email={session.email} />
      </div>

      <BillingSection />

      <div className="mt-10 space-y-4">
        <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">Your identity</h2>
        {profile.date_of_birth === null && (
          <p className="border border-brand-accent bg-brand-accent/[0.06] p-4 text-sm">
            Finish setting up your profile — add your date of birth below so your account details are complete.
          </p>
        )}
        <IdentityForm
          currentFullName={profile.full_name}
          currentDateOfBirth={profile.date_of_birth}
          currentPreference={profile.community_identity_preference}
        />
        {profile.phone === null && (
          <p id="add-phone" className="border border-brand-accent bg-brand-accent/[0.06] p-4 text-sm">
            Add your mobile number below — you’ll need it to book onto any of our events.
          </p>
        )}
        <PhoneForm currentPhone={profile.phone ? formatPhoneForDisplay(profile.phone) : null} />
      </div>

      <div className="mt-10 space-y-4">
        <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">Your journey</h2>
        <Link
          href="/journey"
          className="block border border-rule-hairline p-4 transition-colors hover:bg-foreground/[0.03]"
        >
          <p className="text-sm font-medium">Trophy Room &amp; progress</p>
          <p className="mt-1 text-xs text-muted">
            Your days in, streaks, reviews and every trophy you&apos;ve earned — private to you.
          </p>
          <span className="mt-3 inline-block text-xs font-extrabold uppercase tracking-wide text-brand-accent-deep">
            Open my journey →
          </span>
        </Link>
      </div>

      <div className="mt-10 space-y-4">
        <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">About</h2>
        <Link
          href="/welcome"
          className="block border border-rule-hairline p-4 transition-colors hover:bg-foreground/[0.03]"
        >
          <p className="text-sm font-medium">Why Never Throw In The Towel</p>
          <p className="mt-1 text-xs text-muted">
            Watch Anthony&apos;s welcome video again — the reason this platform exists.
          </p>
          <span className="mt-3 inline-block text-xs font-extrabold uppercase tracking-wide text-brand-accent-deep">
            Watch the welcome video →
          </span>
        </Link>
      </div>

      <div className="mt-10 space-y-4">
        <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">Reminders</h2>
        <TimezoneForm currentTimezone={profile.timezone} />
        <NotificationTimesForm
          morningTime={profile.morning_notification_time}
          nightTime={profile.night_notification_time}
          sundayTime={profile.sunday_notification_time}
        />
        <PushNotificationToggle initiallySubscribed={pushSubscribed} />
      </div>

      <div id="community-guidelines" className="mt-10 scroll-mt-24 space-y-4">
        <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">Community guidelines</h2>
        <p className="text-sm text-muted">
          How the community stays a good place to be. The team reviews every report.
        </p>
        <GuidelinesList />
      </div>

      <div className="mt-10 space-y-4">
        <h2 className="text-[10px] font-extrabold uppercase tracking-[0.14em] text-muted">Your data</h2>
        <div className="border border-rule-hairline p-4">
          <p className="text-sm font-medium">Download your data</p>
          <p className="mt-1 text-xs text-muted">
            A copy of your profile, routines, reviews, steps, badges and community posts, as JSON.
          </p>
          <a
            href="/api/account/export"
            className="mt-3 inline-flex pointer-coarse:min-h-10 items-center border border-rule-border px-3 py-1.5 text-xs font-semibold hover:bg-foreground/[0.03]"
          >
            Download my data
          </a>
        </div>
        <DeleteAccountForm />
      </div>
    </main>
    </div>
  );
}
