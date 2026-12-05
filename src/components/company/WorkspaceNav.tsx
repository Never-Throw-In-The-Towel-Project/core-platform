"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

// The {Company} Workspace section nav. The (company) header is the LIGHT paper
// ground (no ink band), so the tabs use the ground tokens -- foreground for the
// active tab, muted for the rest. (They previously used text-brand-foreground,
// the near-white ink-band text colour, which sat at ~1:1 contrast on paper and
// left the tabs effectively invisible.)
//
// On phones the six tabs don't fit, so the row scrolls sideways within itself;
// the active tab is scrolled into view on load so a deep link to e.g. Settings
// doesn't open with its own tab hidden off the right edge.
const LINKS = [
  { href: "/workspace", label: "Overview", exact: true },
  { href: "/workspace/people", label: "People" },
  { href: "/workspace/challenges", label: "Challenges" },
  { href: "/workspace/events", label: "Events" },
  { href: "/workspace/reports", label: "Reports" },
  { href: "/workspace/settings", label: "Settings" },
];

export function WorkspaceNav() {
  const pathname = usePathname();
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    navRef.current
      ?.querySelector<HTMLElement>('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [pathname]);
  return (
    <nav
      ref={navRef}
      className="mx-auto flex max-w-5xl gap-1 overflow-x-auto overscroll-x-contain px-4"
      aria-label="Workspace sections"
    >
      {LINKS.map((l) => {
        const active = l.exact ? pathname === l.href : pathname === l.href || pathname.startsWith(`${l.href}/`);
        return (
          <Link
            key={l.href}
            href={l.href}
            aria-current={active ? "page" : undefined}
            className={`inline-flex shrink-0 items-center whitespace-nowrap border-b-2 px-3 py-2.5 text-xs font-semibold transition-colors pointer-coarse:min-h-11 ${
              active
                ? "border-brand-accent text-foreground"
                : "border-transparent text-muted hover:text-foreground"
            }`}
          >
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}
