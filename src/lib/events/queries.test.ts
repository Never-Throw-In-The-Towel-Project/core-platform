import { describe, it, expect, vi } from "vitest";

vi.mock("server-only", () => ({}));
// Member names/phones are looked up through the service-role admin client. The
// mock serves `profileRows` and records which columns each lookup selected, so
// the privacy split (HR roster never reads phone) is asserted, not assumed.
let profileRows: unknown[] = [];
const profileSelects: string[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ from: () => makeBuilder(profileRows, (cols) => profileSelects.push(cols)) }),
}));

function makeBuilder(rows: unknown[], onSelect?: (cols: string) => void) {
  const b: Record<string, unknown> = {};
  Object.assign(b, {
    select: (cols: string) => {
      onSelect?.(cols);
      return b;
    },
    eq: () => b,
    in: () => b,
    order: () => b,
    range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
    then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(onF, onR),
  });
  return b;
}

let bookingsData: unknown[];
const client = { from: () => makeBuilder(bookingsData) };

const { listBookingsForEvent, listUpcomingEventsForMember } = await import("./queries");

describe("listBookingsForEvent (E6/E7 M7 -- the roster must page past the 1000-row cap)", () => {
  it("returns every booking across >1000 rows, not a capped 1000", async () => {
    const N = 1500;
    bookingsData = Array.from({ length: N }, (_, i) => ({
      id: `b${String(i).padStart(5, "0")}`,
      event_id: "e1",
      user_id: null,
      guest_name: `Guest ${i}`,
      guest_email: `g${i}@example.com`,
      status: "confirmed",
      created_at: new Date(Date.UTC(2026, 0, 1) + i * 1000).toISOString(),
    }));

    const res = await listBookingsForEvent(
      client as unknown as Parameters<typeof listBookingsForEvent>[0],
      "e1"
    );

    expect(res).toHaveLength(1500);
    expect(res[res.length - 1].guest_name).toBe("Guest 1499");
  });
});

describe("listBookingsForEvent contact details (phone numbers are NTITT-admin only)", () => {
  const rows = [
    {
      id: "b1",
      event_id: "e1",
      user_id: "m1",
      guest_name: null,
      guest_email: null,
      guest_phone: null,
      status: "confirmed",
      created_at: "2026-01-01T00:00:00Z",
    },
    {
      id: "b2",
      event_id: "e1",
      user_id: null,
      guest_name: "Gail Guest",
      guest_email: "gail@example.com",
      guest_phone: "+447400123457",
      status: "confirmed",
      created_at: "2026-01-01T00:01:00Z",
    },
  ];
  const memberProfile = { id: "m1", display_name: "Bold Lynx", full_name: "Mia Member", phone: "+447400123456" };
  const call = (opts?: { includeContact?: boolean }) =>
    listBookingsForEvent(client as unknown as Parameters<typeof listBookingsForEvent>[0], "e1", opts);

  it("NTITT admin roster: real names plus every attendee's number (member + guest)", async () => {
    bookingsData = rows;
    profileRows = [memberProfile];
    profileSelects.length = 0;

    const res = await call({ includeContact: true });

    expect(profileSelects).toEqual(["id, display_name, full_name, phone"]);
    expect(res[0].member).toEqual({ display_name: "Mia Member" });
    expect(res[0].contact_phone).toBe("+447400123456");
    expect(res[1].contact_phone).toBe("+447400123457");
    expect(res[0].contact_phone_display).toBe("+44 7400 123456");
  });

  it("falls back to the handle when a member has no real name on file", async () => {
    bookingsData = rows;
    profileRows = [{ ...memberProfile, full_name: null }];
    const res = await call({ includeContact: true });
    expect(res[0].member).toEqual({ display_name: "Bold Lynx" });
  });

  it("a member with no number yet shows as null, not a crash", async () => {
    bookingsData = rows;
    profileRows = [{ ...memberProfile, phone: null }];
    const res = await call({ includeContact: true });
    expect(res[0].contact_phone).toBeNull();
  });

  it("HR Workspace roster (default): never selects phone, never returns one", async () => {
    bookingsData = rows;
    profileRows = [{ id: "m1", display_name: "Bold Lynx" }];
    profileSelects.length = 0;

    const res = await call();

    expect(profileSelects).toEqual(["id, display_name"]);
    expect(res[0].member).toEqual({ display_name: "Bold Lynx" });
    expect(
      res.every((r) => r.contact_phone === null && r.contact_phone_display === null && r.guest_phone === null)
    ).toBe(true);
  });
});

describe("listUpcomingEventsForMember (decorates with the VIEWER's own booking status)", () => {
  it("scopes the booking read to the given userId, not RLS, so an admin never sees a colleague's status", async () => {
    const eqCalls: Array<[string, unknown]> = [];
    const eventRows = [{ id: "e1" }, { id: "e2" }];
    const bookingRows = [{ event_id: "e1", status: "confirmed" }];
    const builder = (table: string) => {
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: () => b,
        eq: (col: string, val: unknown) => {
          eqCalls.push([col, val]);
          return b;
        },
        in: () => b,
        is: () => b,
        gte: () => b,
        neq: () => b,
        order: () => b,
        then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
          Promise.resolve({ data: table === "events" ? eventRows : bookingRows, error: null }).then(onF, onR),
      });
      return b;
    };
    const client = { from: (table: string) => builder(table) };

    const res = await listUpcomingEventsForMember(
      client as unknown as Parameters<typeof listUpcomingEventsForMember>[0],
      "user-123"
    );

    // The booking read MUST be filtered by the viewer's own user_id (the bug: it
    // relied on RLS, which returns colleagues'/all bookings to hr_admin/ntitt_admin).
    expect(eqCalls).toContainEqual(["user_id", "user-123"]);
    // e1 is booked by this user; e2 is not.
    expect(res.find((e) => e.id === "e1")?.my_booking_status).toBe("confirmed");
    expect(res.find((e) => e.id === "e2")?.my_booking_status).toBeNull();
  });
});
