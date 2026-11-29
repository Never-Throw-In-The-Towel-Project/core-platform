// Pure (no DB, no "server-only") so it's unit-testable -- the roster export
// action assembles rows (resolving member emails server-side) and hands them
// here. A register the organiser can actually use: every row carries a contact
// email, members included, which the old client-side export left blank -- and,
// on the NTITT Admin HQ export, each attendee's mobile number.

export type RosterCsvRow = {
  status: string;
  name: string;
  email: string;
  /** Formatted mobile number ("+44 7400 123456"), "" when none is on file.
   *  Only written when the export is built with `includePhone`. */
  phone?: string;
  type: "Member" | "Guest";
  bookedAt: string;
};

/**
 * Spreadsheet formula injection (OWASP "CSV Injection"): Excel, Google Sheets
 * and Numbers evaluate a cell that starts with = + - @ (or a tab/CR) as a
 * formula. Guest names come from a public form, so "=HYPERLINK(...)" typed as a
 * name would run on an organiser's machine. Prefixing a single quote makes the
 * spreadsheet treat it as plain text.
 */
function neutraliseFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/**
 * A phone number always starts with "+", which spreadsheets would read as a
 * formula ("+44 7400 123456" -> an error). Write it as a text formula instead,
 * ="+44 7400 123456", which Excel and Google Sheets display exactly as the
 * number. Safe because the value is a validated, formatted E.164 number (digits,
 * spaces and a leading +) -- never free text.
 */
function phoneCell(phone: string): string {
  if (!phone) return "";
  if (!/^\+[0-9 ]+$/.test(phone)) return neutraliseFormula(phone);
  return `="${phone}"`;
}

const esc = (s: string) => `"${String(s).replace(/"/g, '""')}"`;

/**
 * RFC-4180-ish CSV: every field quoted, embedded quotes doubled, CRLF rows.
 * `includePhone` adds a Phone column after Email -- NTITT Admin HQ only; the HR
 * Workspace export never carries staff numbers.
 */
export function buildRosterCsv(rows: RosterCsvRow[], { includePhone = false }: { includePhone?: boolean } = {}): string {
  const header = (
    includePhone
      ? ["Status", "Name", "Email", "Phone", "Type", "Booked at"]
      : ["Status", "Name", "Email", "Type", "Booked at"]
  )
    .map(esc)
    .join(",");
  const lines = rows.map((r) => {
    const text = (v: string) => esc(neutraliseFormula(String(v ?? "")));
    const cells = [text(r.status), text(r.name), text(r.email)];
    if (includePhone) cells.push(esc(phoneCell(r.phone ?? "")));
    cells.push(text(r.type), text(r.bookedAt));
    return cells.join(",");
  });
  return [header, ...lines].join("\r\n");
}

/** A safe, descriptive download filename derived from the event title. */
export function rosterCsvFilename(eventTitle: string): string {
  const slug =
    eventTitle
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "event";
  return `${slug}-roster.csv`;
}
