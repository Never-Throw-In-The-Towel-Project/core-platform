"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { signOut } from "@/lib/actions/auth";
import { AskForSupport } from "@/components/AskForSupport";
import type { UserRole } from "@/types/database";

/**
 * The app header's account menu. Two triggers, same menu:
 *  - `avatar`  — the desktop account chip (the member's initial), holding the
 *    role links (Workspace / Control Tower) and Sign out. Settings has its own
 *    gear next to it, so it's omitted here (`includeSettings={false}`).
 *  - `hamburger` — the mobile "☰", where the same items plus Settings collapse,
 *    and (with showCheckIn) the "Get support" entry lives too -- the mobile
 *    home for support now there's no bottom support bar.
 *
 * A small accessible dropdown: toggles on the button, closes on outside-click,
 * Escape, or following a link. Sign out is a server action (there was no
 * sign-out anywhere in the app before this).
 */
export function AppHeaderMenu({
  role,
  trigger,
  initial,
  includeSettings = true,
  showCheckIn = false,
  helplineNumber,
}: {
  role: UserRole;
  trigger: "avatar" | "hamburger";
  initial?: string;
  includeSettings?: boolean;
  /** Show the "Get support" item (the mobile menu, where there's no header
   *  support button and no longer a bottom support bar). */
  showCheckIn?: boolean;
  helplineNumber?: string;
}) {
  const [open, setOpen] = useState(false);
  const [checkInOpen, setCheckInOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    // pointerdown, not mousedown: iOS Safari doesn't dispatch mouse events for
    // a tap on non-interactive content, so with mousedown a tap outside the
    // open menu on an iPhone never closed it.
    function onPointerDown(e: PointerEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const itemClass =
    "flex w-full items-center px-4 py-2.5 text-left text-xs pointer-coarse:min-h-11 font-semibold text-brand-foreground/80 hover:bg-white/5 hover:text-brand-foreground";

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-label={trigger === "avatar" ? "Account menu" : "Menu"}
        aria-haspopup="menu"
        aria-expanded={open}
        className={
          trigger === "avatar"
            ? "grid h-10 w-10 place-items-center border border-ink-hairline text-xs font-extrabold text-brand-foreground hover:bg-white/5"
            : "grid h-10 w-10 place-items-center text-brand-foreground/80 hover:text-brand-foreground"
        }
      >
        {trigger === "avatar" ? (
          <span aria-hidden>{initial ?? "?"}</span>
        ) : (
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.8" strokeLinecap="square" />
          </svg>
        )}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-40 mt-2 w-44 max-w-[calc(100vw-2rem)] border border-ink-hairline bg-brand-background py-1 shadow-lg"
        >
          {showCheckIn && (
            <button
              role="menuitem"
              type="button"
              onClick={() => {
                setOpen(false);
                setCheckInOpen(true);
              }}
              className={`${itemClass} border-b border-ink-hairline !text-brand-accent-light-2 hover:!text-brand-accent-light`}
            >
              Get support
            </button>
          )}
          {role === "hr_admin" && (
            <Link role="menuitem" href="/workspace" onClick={() => setOpen(false)} className={itemClass}>
              Workspace
            </Link>
          )}
          {role === "ntitt_admin" && (
            <Link role="menuitem" href="/admin" onClick={() => setOpen(false)} className={itemClass}>
              NTITT Admin
            </Link>
          )}
          {includeSettings && (
            <Link role="menuitem" href="/settings" onClick={() => setOpen(false)} className={itemClass}>
              Settings
            </Link>
          )}
          <form action={signOut}>
            <button role="menuitem" type="submit" className={itemClass}>
              Sign out
            </button>
          </form>
        </div>
      )}

      {/* Mounted OUTSIDE the collapsible panel so the dialog survives the menu
          closing (the panel unmounts on close). Opened by the menu item above. */}
      {showCheckIn && (
        <AskForSupport
          helplineNumber={helplineNumber}
          hideTrigger
          open={checkInOpen}
          onOpenChange={setCheckInOpen}
        />
      )}
    </div>
  );
}
