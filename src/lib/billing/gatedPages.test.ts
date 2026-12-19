/**
 * Security recon L6: every page under the (gated) route group must check the
 * paywall itself, as the FIRST thing its default export does.
 *
 * The (gated) layout also checks, but Next.js keeps a shared layout across soft
 * navigations between its pages, so on its own the layout lets a trial or
 * licence that lapsed mid-session keep working until a hard reload. This test
 * reads the page sources, so a new Pro page without the check fails CI.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const GATED = join(process.cwd(), "src/app/(app)/(gated)");

function pages(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return pages(p);
    return name === "page.tsx" ? [p] : [];
  });
}

/** The body of the default export, up to the first statement after the guard. */
function firstStatement(src: string): string | null {
  const start = src.search(/^export default async function\b/m);
  if (start < 0) return null;
  // Walk to the end of the parameter list, then to the opening brace of the body.
  let depth = 0;
  let i = src.indexOf("(", start);
  for (; i < src.length; i++) {
    if (src[i] === "(") depth++;
    else if (src[i] === ")" && --depth === 0) break;
  }
  const body = src.indexOf("{", i); // the function body opens after the parameter list
  const rest = src
    .slice(body + 1)
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("//"));
  return rest[0] ?? null;
}

describe("(gated) pages", () => {
  const found = pages(GATED);

  it("finds the gated pages (guards against a moved route group)", () => {
    expect(found.length).toBeGreaterThanOrEqual(20);
  });

  it.each(found.map((p) => relative(GATED, p)))("%s calls requireFullAccess() first", (rel) => {
    const src = readFileSync(join(GATED, rel), "utf8");
    expect(src).toMatch(/import \{ requireFullAccess \} from "@\/lib\/billing\/entitlement";/);
    expect(firstStatement(src)).toBe("await requireFullAccess();");
  });
});
