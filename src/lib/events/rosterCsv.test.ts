import { describe, it, expect } from "vitest";
import { buildRosterCsv, rosterCsvFilename, type RosterCsvRow } from "./rosterCsv";

describe("buildRosterCsv", () => {
  it("writes a header even with no rows", () => {
    expect(buildRosterCsv([])).toBe('"Status","Name","Email","Type","Booked at"');
  });

  it("includes the member email that the old client export left blank", () => {
    const rows: RosterCsvRow[] = [
      { status: "Confirmed", name: "Andy", email: "andy@work.co", type: "Member", bookedAt: "2026-09-01T10:00:00Z" },
    ];
    const csv = buildRosterCsv(rows);
    expect(csv).toContain('"andy@work.co"');
    expect(csv.split("\r\n")).toHaveLength(2);
  });

  it("escapes quotes and keeps commas inside a field", () => {
    const rows: RosterCsvRow[] = [
      { status: "Waitlist", name: 'Sam "Sammy", Jr', email: "", type: "Guest", bookedAt: "x" },
    ];
    const csv = buildRosterCsv(rows);
    // embedded quotes doubled, whole field wrapped -> the comma doesn't split columns
    expect(csv).toContain('"Sam ""Sammy"", Jr"');
  });

  it("uses CRLF between rows", () => {
    const rows: RosterCsvRow[] = [
      { status: "Confirmed", name: "A", email: "a@b.co", type: "Member", bookedAt: "t" },
    ];
    expect(buildRosterCsv(rows)).toContain("\r\n");
  });
});

describe("buildRosterCsv phone column (NTITT Admin HQ export)", () => {
  const row: RosterCsvRow = {
    status: "Confirmed",
    name: "Mia Member",
    email: "mia@work.co",
    phone: "+44 7400 123456",
    type: "Member",
    bookedAt: "2026-09-01T10:00:00Z",
  };

  it("adds a Phone column after Email only when asked", () => {
    expect(buildRosterCsv([], { includePhone: true })).toBe(
      '"Status","Name","Email","Phone","Type","Booked at"'
    );
    expect(buildRosterCsv([row])).not.toContain("7400");
  });

  it("writes the number as a text formula so spreadsheets don't mangle the leading +", () => {
    const line = buildRosterCsv([row], { includePhone: true }).split("\r\n")[1];
    expect(line).toBe('"Confirmed","Mia Member","mia@work.co","=""+44 7400 123456""","Member","2026-09-01T10:00:00Z"');
  });

  it("leaves the cell empty when no number is on file", () => {
    const line = buildRosterCsv([{ ...row, phone: "" }], { includePhone: true }).split("\r\n")[1];
    expect(line).toContain('"mia@work.co","","Member"');
  });
});

describe("buildRosterCsv formula-injection guard", () => {
  it.each(["=HYPERLINK(\"http://evil\")", "+1+1", "-2+3", "@SUM(A1)"])("neutralises a name starting %j", (name) => {
    const csv = buildRosterCsv([{ status: "Confirmed", name, email: "", type: "Guest", bookedAt: "t" }]);
    expect(csv.split("\r\n")[1]).toContain(`"'${name.replace(/"/g, '""')}"`);
  });

  it("leaves ordinary text alone", () => {
    const csv = buildRosterCsv([{ status: "Confirmed", name: "Ann-Marie", email: "", type: "Guest", bookedAt: "t" }]);
    expect(csv).toContain('"Ann-Marie"');
  });
});

describe("rosterCsvFilename", () => {
  it("slugifies the title", () => {
    expect(rosterCsvFilename("Cold Plunge River Dip")).toBe("cold-plunge-river-dip-roster.csv");
  });

  it("falls back to 'event' for a title with no usable characters", () => {
    expect(rosterCsvFilename("!!!")).toBe("event-roster.csv");
  });
});
