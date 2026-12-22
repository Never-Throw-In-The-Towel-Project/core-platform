import { describe, it, expect, vi, beforeEach } from "vitest";

// Covers the phone-number requirements on the booking + roster-export actions:
//   - bookEvent saves an inline-typed number before booking, and turns
//     book_event()'s "phone number required" refusal into a clear prompt;
//   - requestGuestBooking requires a guest number and never overwrites one
//     already on a booking from the public form;
//   - exportEventRoster adds a Phone column for ntitt_admin only.

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" }) }));

// M5: Turnstile verification. Passes by default so the existing guest-booking
// cases exercise the rest of the flow; the M5 block below drives it directly.
type TurnstileResult = { ok: true } | { ok: false; reason: string };
type TurnstileFn = (token: unknown, opts: { expectedAction: string; remoteIp?: string | null }) => Promise<TurnstileResult>;
const verifyTurnstile = vi.fn<TurnstileFn>(async () => ({ ok: true }));
vi.mock("@/lib/security/turnstile", () => ({
  verifyTurnstileToken: (token: unknown, opts: { expectedAction: string; remoteIp?: string | null }) =>
    verifyTurnstile(token, opts),
  clientIpFrom: (h: Headers) => h.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null,
}));

let profileRole: "ntitt_admin" | "hr_admin" | "employee" = "employee";
vi.mock("@/lib/auth/dal", () => ({
  verifySession: () => Promise.resolve({ userId: "u1", email: "u1@example.com" }),
  getProfile: () => Promise.resolve({ id: "u1", role: profileRole, company_id: "c1" }),
}));

vi.mock("@/lib/events/guestToken", () => ({
  signBookingToken: () => Promise.resolve("tok"),
  verifyBookingToken: () => Promise.resolve(true),
}));
const sendGuestEmail = vi.fn(() => Promise.resolve({ ok: true }));
vi.mock("@/lib/events/guestEmail", () => ({
  sendGuestBookingConfirmEmail: (...a: unknown[]) => sendGuestEmail(...(a as [])),
}));
vi.mock("@/lib/events/notify", () => ({
  notifyEventBookers: vi.fn(),
  notifyPromotedBooking: vi.fn(),
  notifyEventGuests: vi.fn(),
}));

// ---- a small recording fake of the supabase-js query builder ---------------
type Call = { table: string; op: string; args: unknown[] };
let calls: Call[] = [];
// Per-table canned results for the terminal await / maybeSingle / single.
let results: Record<string, unknown> = {};
let rpcResult: { data: unknown; error: { message: string } | null } = { data: "confirmed", error: null };
const rpc = vi.fn(() => Promise.resolve(rpcResult));

function builder(table: string) {
  const resultFor = (op: string) => {
    const r = results[`${table}.${op}`] ?? results[table];
    return typeof r === "function" ? (r as () => unknown)() : r ?? { data: null, error: null };
  };
  let lastOp = "select";
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "neq", "in", "is", "gte", "order", "range", "overrideTypes"]) {
    b[m] = (...args: unknown[]) => {
      calls.push({ table, op: m, args });
      return b;
    };
  }
  for (const m of ["insert", "update", "delete"]) {
    b[m] = (...args: unknown[]) => {
      calls.push({ table, op: m, args });
      lastOp = m;
      return b;
    };
  }
  b.maybeSingle = () => Promise.resolve(resultFor("maybeSingle"));
  b.single = () => Promise.resolve(resultFor(`${lastOp}.single`));
  b.then = (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
    Promise.resolve(resultFor(lastOp)).then(onF, onR);
  return b;
}
const client = {
  from: (t: string) => builder(t),
  rpc: (...a: unknown[]) => rpc(...(a as [])),
  auth: { admin: { getUserById: (id: string) => Promise.resolve({ data: { user: { email: `${id}@example.com` } } }) } },
};
vi.mock("@/lib/supabase/server", () => ({ createClient: () => Promise.resolve(client) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => client }));

const { bookEvent, requestGuestBooking, exportEventRoster } = await import("./events");
const { initialRoutineState } = await import("./routineState");

const EVENT_ID = "6f9619ff-8b86-4d11-b42d-00c04fc964ff";
function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}
const updatesTo = (table: string) => calls.filter((c) => c.table === table && c.op === "update");

beforeEach(() => {
  vi.clearAllMocks();
  calls = [];
  results = {};
  rpcResult = { data: "confirmed", error: null };
  profileRole = "employee";
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.example.test");
});

describe("bookEvent -- a mobile number is mandatory", () => {
  it("books straight away when no phone field is posted (number already on file)", async () => {
    const state = await bookEvent(initialRoutineState, fd({ eventId: EVENT_ID }));
    expect(updatesTo("profiles")).toHaveLength(0);
    expect(rpc).toHaveBeenCalledWith("book_event", { p_event_id: EVENT_ID });
    expect(state.status).toBe("success");
  });

  it("saves an inline-typed number (E.164, own row) and then books", async () => {
    const state = await bookEvent(initialRoutineState, fd({ eventId: EVENT_ID, phone: "07400 123456" }));
    expect(updatesTo("profiles")[0].args[0]).toEqual({ phone: "+447400123456" });
    expect(calls).toContainEqual({ table: "profiles", op: "eq", args: ["id", "u1"] });
    expect(rpc).toHaveBeenCalledOnce();
    expect(state.status).toBe("success");
  });

  it("stops on an invalid number before writing or booking", async () => {
    const state = await bookEvent(initialRoutineState, fd({ eventId: EVENT_ID, phone: "12345" }));
    expect(state.status).toBe("error");
    expect(updatesTo("profiles")).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("turns the database's phone refusal into an 'add your number' prompt", async () => {
    rpcResult = { data: null, error: { message: "phone number required" } };
    const state = await bookEvent(initialRoutineState, fd({ eventId: EVENT_ID }));
    expect(state).toEqual({
      status: "error",
      message: "Add your mobile number to book — we need it to contact you about the event.",
    });
  });

  it("keeps the generic message for other refusals", async () => {
    rpcResult = { data: null, error: { message: "event not bookable" } };
    const state = await bookEvent(initialRoutineState, fd({ eventId: EVENT_ID }));
    expect(state.status).toBe("error");
    if (state.status === "error") expect(state.message).toMatch(/can’t book onto this event/);
  });
});

describe("requestGuestBooking -- guests must give a mobile number", () => {
  const openEvent = {
    data: {
      id: EVENT_ID,
      title: "River dip",
      slug: "river-dip",
      starts_at: new Date(Date.now() + 86_400_000).toISOString(),
      ends_at: null,
      is_published: true,
      cancelled_at: null,
      company_id: null,
    },
    error: null,
  };
  const guestForm = { eventId: EVENT_ID, name: "Gail Guest", email: "Gail@Example.com", phone: "07400 123457" };

  it("refuses a booking without a number", async () => {
    const { phone: _p, ...noPhone } = guestForm;
    void _p;
    const state = await requestGuestBooking(initialRoutineState, fd(noPhone));
    expect(state).toEqual({ status: "error", message: "Enter your mobile number." });
    expect(calls).toHaveLength(0);
  });

  it("stores the number (E.164) on the new pending booking", async () => {
    results = {
      "events.maybeSingle": openEvent,
      "event_bookings.maybeSingle": { data: null, error: null },
      "event_bookings.select": { count: 0, error: null },
      "event_bookings.insert.single": { data: { id: "bk1" }, error: null },
    };
    const state = await requestGuestBooking(initialRoutineState, fd(guestForm));
    const insert = calls.find((c) => c.table === "event_bookings" && c.op === "insert");
    expect(insert?.args[0]).toEqual({
      event_id: EVENT_ID,
      guest_name: "Gail Guest",
      guest_email: "gail@example.com",
      guest_phone: "+447400123457",
      status: "pending",
    });
    expect(state.status).toBe("success");
  });

  it("fills in a number on an older pending request that has none", async () => {
    results = {
      "events.maybeSingle": openEvent,
      "event_bookings.select": { count: 0, error: null },
      "event_bookings.maybeSingle": {
        data: { id: "bk1", status: "pending", guest_name: "Gail", guest_phone: null, updated_at: new Date().toISOString() },
        error: null,
      },
    };
    await requestGuestBooking(initialRoutineState, fd(guestForm));
    const fill = updatesTo("event_bookings").find((c) => (c.args[0] as Record<string, unknown>).guest_phone);
    expect(fill?.args[0]).toEqual({ guest_phone: "+447400123457" });
    // ...and only while it's still empty (race-safe guard).
    expect(calls).toContainEqual({ table: "event_bookings", op: "is", args: ["guest_phone", null] });
  });

  it("never overwrites a number already on a booking from the public form", async () => {
    results = {
      "events.maybeSingle": openEvent,
      "event_bookings.select": { count: 0, error: null },
      "event_bookings.maybeSingle": {
        data: { id: "bk1", status: "pending", guest_name: "Gail", guest_phone: "+447400999999", updated_at: new Date().toISOString() },
        error: null,
      },
    };
    await requestGuestBooking(initialRoutineState, fd(guestForm));
    const touched = updatesTo("event_bookings").filter((c) => "guest_phone" in (c.args[0] as object));
    expect(touched).toHaveLength(0);
  });
});

describe("requestGuestBooking -- Turnstile bot check (M5)", () => {
  const guestForm = {
    eventId: EVENT_ID,
    name: "Gail Guest",
    email: "victim@example.com",
    phone: "07400 123457",
    "cf-turnstile-response": "tok-from-widget",
  };

  it.each([
    ["missing_token", "Please complete the quick check and try again."],
    ["rejected", "Please complete the quick check and try again."],
    ["action_mismatch", "Please complete the quick check and try again."],
    ["not_configured", "Guest booking isn’t available right now — please sign in to book."],
    ["unavailable", "We couldn’t check this request just now — please try again, or sign in to book."],
  ])("refuses (%s) before touching the DB or sending any email", async (reason, message) => {
    verifyTurnstile.mockResolvedValueOnce({ ok: false, reason });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const state = await requestGuestBooking(initialRoutineState, fd(guestForm));
    errSpy.mockRestore();
    expect(state).toEqual({ status: "error", message });
    expect(calls).toHaveLength(0);
    expect(sendGuestEmail).not.toHaveBeenCalled();
  });

  it("verifies the submitted token server-side with the guest_booking action and the client IP", async () => {
    verifyTurnstile.mockResolvedValueOnce({ ok: false, reason: "rejected" });
    await requestGuestBooking(initialRoutineState, fd(guestForm));
    expect(verifyTurnstile).toHaveBeenCalledWith("tok-from-widget", {
      expectedAction: "guest_booking",
      remoteIp: "203.0.113.7",
    });
  });
});

describe("exportEventRoster -- phone numbers are NTITT-admin only", () => {
  function seedRoster(companyId: string | null) {
    results = {
      "events.maybeSingle": { data: { title: "River dip", company_id: companyId }, error: null },
      event_bookings: {
        data: [
          { status: "confirmed", user_id: "m1", guest_name: null, guest_email: null, guest_phone: null, created_at: "t1" },
          { status: "confirmed", user_id: null, guest_name: "Gail", guest_email: "g@x.co", guest_phone: "+447400123457", created_at: "t2" },
        ],
        error: null,
      },
      profiles: {
        data: [{ id: "m1", display_name: "Bold Lynx", full_name: "Mia Member", phone: "+447400123456" }],
        error: null,
      },
    };
  }

  it("ntitt_admin: Phone column with every attendee's number, members by real name", async () => {
    profileRole = "ntitt_admin";
    seedRoster(null);
    const res = await exportEventRoster(EVENT_ID);
    if ("error" in res) throw new Error(res.error);
    const [header, member, guest] = res.csv.split("\r\n");
    expect(header).toBe('"Status","Name","Email","Phone","Type","Booked at"');
    expect(member).toContain('"Mia Member"');
    expect(member).toContain('"=""+44 7400 123456"""');
    expect(guest).toContain('"=""+44 7400 123457"""');
    expect(calls).toContainEqual({ table: "profiles", op: "select", args: ["id, display_name, full_name, phone"] });
  });

  it("hr_admin: no Phone column, and phone is never even selected", async () => {
    profileRole = "hr_admin";
    seedRoster("c1");
    const res = await exportEventRoster(EVENT_ID);
    if ("error" in res) throw new Error(res.error);
    expect(res.csv.split("\r\n")[0]).toBe('"Status","Name","Email","Type","Booked at"');
    expect(res.csv).not.toContain("7400");
    expect(calls).toContainEqual({ table: "profiles", op: "select", args: ["id, display_name"] });
    expect(calls).toContainEqual({
      table: "event_bookings",
      op: "select",
      args: ["status, user_id, guest_name, guest_email, created_at"],
    });
  });
});
