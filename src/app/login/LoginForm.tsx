"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { AuthCaptcha } from "@/components/security/AuthCaptcha";
import {
  signInWithMagicLink,
  signInWithPassword,
  type MagicLinkState,
  type PasswordLoginState,
} from "@/lib/actions/auth";

const initialMagicLinkState: MagicLinkState = { status: "idle" };
const initialPasswordState: PasswordLoginState = { status: "idle" };

export function LoginForm({ next }: { next?: string }) {
  const [mode, setMode] = useState<"magic-link" | "password">("magic-link");
  // A new key gives the link form a clean start after "sent".
  const [attempt, setAttempt] = useState(0);

  return mode === "magic-link" ? (
    <MagicLinkForm
      key={attempt}
      next={next}
      onUsePassword={() => setMode("password")}
      onStartAgain={() => setAttempt((n) => n + 1)}
    />
  ) : (
    <PasswordForm next={next} onUseMagicLink={() => setMode("magic-link")} />
  );
}

function MagicLinkForm({
  next,
  onUsePassword,
  onStartAgain,
}: {
  next?: string;
  onUsePassword: () => void;
  onStartAgain: () => void;
}) {
  const [state, formAction, isPending] = useActionState(signInWithMagicLink, initialMagicLinkState);

  if (state.status === "sent") {
    return (
      <div role="status" className="flex max-w-sm flex-col gap-3 text-center">
        {/* Never says whether the account exists (lib/auth/neutralSend.ts). */}
        <p className="text-foreground/80">
          If that email has an account, we’ve sent it a sign-in link. Check your inbox.
        </p>
        <p className="text-sm text-muted">
          Nothing after a few minutes? Look in your spam folder, and make sure you used the email you signed up with.
        </p>
        <button type="button" onClick={onStartAgain} className="pointer-coarse:min-h-10 text-sm text-muted underline hover:text-foreground">
          Try a different email
        </button>
      </div>
    );
  }

  return (
    <form action={formAction} className="flex w-full max-w-sm flex-col gap-3">
      {next && <input type="hidden" name="next" value={next} />}
      <label className="text-sm">
        Email
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2.5"
        />
      </label>
      <AuthCaptcha action="magic_link" resetOn={state} />
      {state.status === "error" && <p className="text-sm text-brand-accent-deep">{state.message}</p>}
      <button
        type="submit"
        disabled={isPending}
        className="pointer-coarse:min-h-11 bg-brand-accent px-4 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:opacity-50"
      >
        {isPending ? "Sending…" : "Send sign-in link"}
      </button>
      <button type="button" onClick={onUsePassword} className="pointer-coarse:min-h-10 text-sm text-muted underline hover:text-foreground">
        Sign in with a password instead
      </button>
    </form>
  );
}

function PasswordForm({ next, onUseMagicLink }: { next?: string; onUseMagicLink: () => void }) {
  const [state, formAction, isPending] = useActionState(signInWithPassword, initialPasswordState);

  return (
    <form action={formAction} className="flex w-full max-w-sm flex-col gap-3">
      {next && <input type="hidden" name="next" value={next} />}
      <label className="text-sm">
        Email
        <input
          name="email"
          type="email"
          required
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2.5"
        />
      </label>
      <label className="text-sm">
        Password
        <input
          name="password"
          type="password"
          required
          autoComplete="current-password"
          className="mt-1 w-full border border-rule-border bg-transparent px-3 py-2.5"
        />
      </label>
      <AuthCaptcha action="password_login" resetOn={state} />
      {state.status === "error" && <p className="text-sm text-brand-accent-deep">{state.message}</p>}
      <button
        type="submit"
        disabled={isPending}
        className="pointer-coarse:min-h-11 bg-brand-accent px-4 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground disabled:opacity-50"
      >
        {isPending ? "Signing in…" : "Sign in"}
      </button>
      <button type="button" onClick={onUseMagicLink} className="pointer-coarse:min-h-10 text-sm text-muted underline hover:text-foreground">
        Use a sign-in link instead
      </button>
      <Link href="/forgot-password" className="flex pointer-coarse:min-h-10 items-center text-sm text-muted underline hover:text-foreground sm:block">
        Forgot your password?
      </Link>
    </form>
  );
}
