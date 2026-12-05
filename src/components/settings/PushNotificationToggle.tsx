"use client";

import { useState, useSyncExternalStore, useTransition } from "react";
import { unsubscribeFromPush } from "@/lib/actions/pushSubscription";
import { enablePushSubscription, isPushSupported } from "@/lib/notifications/pushClient";

export function PushNotificationToggle({ initiallySubscribed }: { initiallySubscribed: boolean }) {
  const [subscribed, setSubscribed] = useState(initiallySubscribed);
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  // Browser capability, read hydration-safely: the server (and the first client
  // render) can't know it, so they agree on `null` ("not known yet") and the
  // real answer applies right after hydration. Calling isPushSupported() during
  // render made the server say "unsupported" while the browser rendered the
  // toggle -- a hydration mismatch that forced React to re-render the whole
  // settings subtree on every visit.
  const supported = useSyncExternalStore(subscribeNever, isPushSupported, () => null);

  function handleEnable() {
    setError(null);
    startTransition(async () => {
      const result = await enablePushSubscription();
      if (result.ok) {
        setSubscribed(true);
      } else {
        setError(result.error ?? "Something went wrong. Please try again.");
      }
    });
  }

  function handleDisable() {
    setError(null);
    startTransition(async () => {
      try {
        const registration = await navigator.serviceWorker.ready;
        const subscription = await registration.pushManager.getSubscription();
        if (subscription) {
          await unsubscribeFromPush(subscription.endpoint);
          await subscription.unsubscribe();
        }
        setSubscribed(false);
      } catch {
        setError("Something went wrong. Please try again.");
      }
    });
  }

  if (supported === false) {
    return (
      <div className="border border-rule-hairline p-4 text-sm text-muted">
        Push notifications aren&apos;t supported in this browser.
      </div>
    );
  }

  return (
    <div className="border border-rule-hairline p-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm font-medium">Push notifications</p>
          <p className="mt-1 text-xs text-muted">
            A reminder at your Morning/Night Routine and Set Up Sunday times, if set.
          </p>
        </div>
        <button
          type="button"
          disabled={isPending || supported === null}
          onClick={subscribed ? handleDisable : handleEnable}
          className="pointer-coarse:min-h-11 shrink-0 border border-rule-border px-3 py-1.5 text-xs font-semibold disabled:opacity-50"
        >
          {isPending ? "…" : subscribed ? "Enabled ✓" : "Enable"}
        </button>
      </div>
      {error && <p className="mt-2 text-xs text-brand-accent-deep">{error}</p>}
    </div>
  );
}

// Push support doesn't change while the page is open, so there's nothing to
// subscribe to.
function subscribeNever() {
  return () => {};
}
