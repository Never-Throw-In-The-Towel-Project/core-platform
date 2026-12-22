// CSP violation report -> the small, safe set of fields we log (finding L8).
//
// A CSP report is attacker-influenced input from an unauthenticated POST, and
// the browser-built parts of it carry more than we want in function logs:
//   * `document-uri` / `referrer` / `source-file` are full URLs, including the
//     query string -- and several of this app's pages carry secrets there (the
//     /support/ack and /events/confirm|cancel HMAC tokens, auth `token_hash`).
//   * `original-policy` is our own (known, multi-KB) policy, repeated per report.
//   * `script-sample` is up to 40 chars of whatever inline code was blocked,
//     which can include page data.
// So we keep only what diagnoses a violation -- which directive, what was
// blocked (origin + path), on which page (path only), where (file/line/col),
// enforce vs report -- strip every query string and fragment, and bound each
// string. Both wire formats are handled: the legacy `report-uri` body
// (`{"csp-report": {...}}`, kebab-case) and the Reporting API
// (`[{type:"csp-violation", body:{...}}]`, camelCase).

export interface CspViolationSummary {
  directive: string | null;
  blocked: string | null;
  document: string | null;
  source: string | null;
  line: number | null;
  column: number | null;
  disposition: string | null;
  status: number | null;
}

const MAX_FIELD = 300;
const MAX_REPORTS = 10;

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function clip(v: string | null): string | null {
  if (v === null) return null;
  // Strip control characters so a crafted value can't forge extra log lines.
  const clean = v.replace(/[\u0000-\u001f\u007f]/g, "");
  return clean.length > MAX_FIELD ? `${clean.slice(0, MAX_FIELD)}…` : clean;
}

/** A URL reduced to origin + path (no query, no fragment, no credentials).
 *  Keyword values the browser uses for non-URL sources (`inline`, `eval`,
 *  `data`, `blob`, ...) pass through as-is. */
export function scrubUrl(v: unknown): string | null {
  const s = str(v);
  if (s === null) return null;
  if (/^[a-z-]+$/i.test(s)) return clip(s);
  try {
    const u = new URL(s);
    if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "wss:" || u.protocol === "ws:") {
      return clip(`${u.protocol}//${u.host}${u.pathname}`);
    }
    // data:, blob:, chrome-extension:, ... -- the scheme is the useful part.
    return clip(u.protocol.replace(/:$/, ""));
  } catch {
    // Not a URL: keep only up to any query/fragment.
    return clip(s.split(/[?#]/)[0] || null);
  }
}

function fromLegacy(r: Record<string, unknown>): CspViolationSummary {
  return {
    directive: clip(str(r["effective-directive"]) ?? str(r["violated-directive"])),
    blocked: scrubUrl(r["blocked-uri"]),
    document: scrubUrl(r["document-uri"]),
    source: scrubUrl(r["source-file"]),
    line: num(r["line-number"]),
    column: num(r["column-number"]),
    disposition: clip(str(r["disposition"])),
    status: num(r["status-code"]),
  };
}

function fromReportingApi(b: Record<string, unknown>): CspViolationSummary {
  return {
    directive: clip(str(b.effectiveDirective) ?? str(b.violatedDirective)),
    blocked: scrubUrl(b.blockedURL),
    document: scrubUrl(b.documentURL),
    source: scrubUrl(b.sourceFile),
    line: num(b.lineNumber),
    column: num(b.columnNumber),
    disposition: clip(str(b.disposition)),
    status: num(b.statusCode),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Parse a raw report body into at most MAX_REPORTS safe summaries. Anything
 *  unrecognised yields an empty list (logged as a count, never echoed). */
export function summarizeCspReport(raw: string): CspViolationSummary[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (isObj(parsed) && isObj(parsed["csp-report"])) {
    return [fromLegacy(parsed["csp-report"])];
  }
  if (Array.isArray(parsed)) {
    return parsed
      .filter((e): e is Record<string, unknown> => isObj(e) && e.type === "csp-violation" && isObj(e.body))
      .slice(0, MAX_REPORTS)
      .map((e) => fromReportingApi(e.body as Record<string, unknown>));
  }
  return [];
}
