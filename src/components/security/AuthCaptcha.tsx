"use client";

import { useEffect, useRef, useState } from "react";
import { TurnstileWidget, TURNSTILE_SITE_KEY, type TurnstileHandle } from "@/components/security/TurnstileWidget";
import { AUTH_CAPTCHA_FIELD } from "@/lib/security/authCaptcha";

/**
 * Bot check for a login / signup / reset form. Place it inside the <form>: the
 * token travels as a hidden field.
 *
 * It never blocks the submit itself. If the check can't load (a content blocker,
 * a Cloudflare outage) the form still submits and Supabase Auth decides, so
 * nobody is locked out while its CAPTCHA setting is off.
 *
 * `resetOn` is the action's state: every result means the single-use token has
 * been spent, so a new one is fetched.
 */
export function AuthCaptcha({ action, resetOn }: { action: string; resetOn: unknown }) {
  const [token, setToken] = useState<string | null>(null);
  const widgetRef = useRef<TurnstileHandle>(null);
  const lastState = useRef(resetOn);

  useEffect(() => {
    if (lastState.current === resetOn) return;
    lastState.current = resetOn;
    widgetRef.current?.reset();
  }, [resetOn]);

  if (!TURNSTILE_SITE_KEY) return null;

  return (
    <>
      <TurnstileWidget ref={widgetRef} action={action} onToken={setToken} />
      <input type="hidden" name={AUTH_CAPTCHA_FIELD} value={token ?? ""} />
    </>
  );
}
