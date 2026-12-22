import { NextResponse, type NextRequest } from "next/server";
import { readBodyCapped } from "@/lib/http/readBodyCapped";
import { summarizeCspReport } from "@/lib/security/cspReport";

/**
 * CSP violation sink (E15).
 *
 * The Report-Only Content-Security-Policy points its `report-uri` here (see
 * src/lib/security/headers.ts). Browsers POST a JSON report describing what the
 * policy WOULD have blocked; we log it so we can confirm the policy is clean
 * against real traffic before a follow-up flips CSP to enforcing.
 *
 * - We only LOG -- nothing is stored.
 * - L8: the body is read as a STREAM with a hard 16 KB cutoff (readBodyCapped),
 *   so a chunked POST with no Content-Length can't make this unauthenticated
 *   route buffer an unbounded body. (Previously `request.text()` read it all
 *   first and only then compared the length.)
 * - L8: only selected, scrubbed fields are logged (summarizeCspReport) -- never
 *   the raw body, which carried full page URLs incl. query-string tokens and
 *   any attacker-chosen text.
 * - Unauthenticated by design: reports come from browsers with no session, and
 *   this route lives under /api/*, which the proxy excludes from the auth gate.
 */
export const dynamic = "force-dynamic";

// A CSP report is ~1 KB; cap generously but firmly.
const MAX_BYTES = 16 * 1024;

export async function POST(request: NextRequest) {
  try {
    const body = await readBodyCapped(request, MAX_BYTES);
    if (!body.ok) {
      return new NextResponse(null, { status: body.reason === "too_large" ? 413 : 400 });
    }

    const violations = summarizeCspReport(body.text);
    if (violations.length === 0) {
      console.warn("[csp-report] unrecognised report body", { length: body.text.length });
    }
    for (const v of violations) {
      // One structured line per violation -- surfaces in the function logs.
      console.warn("[csp-report]", JSON.stringify(v));
    }
  } catch {
    // A telemetry sink must never throw back at the browser.
  }

  return new NextResponse(null, { status: 204 });
}
