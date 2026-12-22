import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("server-only", () => ({}));

const redirectMock = vi.fn();
vi.mock("next/navigation", () => ({ redirect: (...args: unknown[]) => redirectMock(...args) }));

const verifyAckTokenMock = vi.fn();
const dispatchSupportAlertMock = vi.fn();
vi.mock("@/lib/support/alert", () => ({
  verifyAckToken: (...args: unknown[]) => verifyAckTokenMock(...args),
  dispatchSupportAlert: (...args: unknown[]) => dispatchSupportAlertMock(...args),
}));

const getProfileMock = vi.fn();
vi.mock("@/lib/auth/dal", () => ({ getProfile: (...args: unknown[]) => getProfileMock(...args) }));

// A single flexible supabase query-builder mock shared by the session
// (createClient) and admin (createAdminClient) clients. Terminal calls resolve
// via a per-client resolver keyed by (table, op); write payloads are captured
// per client so tests can assert WHICH client touched the DB (M4: members no
// longer have UPDATE on support_requests, so every update must be service-role).
type QueryResult = { data: unknown; error: unknown };
type ResolveCtx = { table: string; op: string };

const insertMock = vi.fn(); // any client
const updateMock = vi.fn(); // any client
const sessionInsertMock = vi.fn();
const sessionUpdateMock = vi.fn();
const adminInsertMock = vi.fn();
const adminUpdateMock = vi.fn();
const rpcMock = vi.fn();

let serverResolver: (ctx: ResolveCtx) => QueryResult;
let adminResolver: (ctx: ResolveCtx) => QueryResult;
let rpcResolver: (fn: string, args: Record<string, unknown>) => QueryResult;

function builderFor(
  resolver: (ctx: ResolveCtx) => QueryResult,
  table: string,
  writes: { insert: (table: string, payload: unknown) => void; update: (table: string, payload: unknown) => void }
) {
  const ctx: ResolveCtx = { table, op: "select" };
  const b: Record<string, unknown> = {};
  Object.assign(b, {
    select: () => b,
    insert: (payload: unknown) => {
      ctx.op = "insert";
      insertMock(payload);
      writes.insert(table, payload);
      return b;
    },
    update: (payload: unknown) => {
      ctx.op = "update";
      updateMock(payload);
      writes.update(table, payload);
      return b;
    },
    eq: () => b,
    gte: () => b,
    order: () => b,
    limit: () => Promise.resolve(resolver(ctx)),
    single: () => Promise.resolve(resolver(ctx)),
    maybeSingle: () => Promise.resolve(resolver(ctx)),
    // Makes the builder awaitable for chains with no explicit terminal
    // (e.g. `.update(...).eq(...)`).
    then: (onF: (v: QueryResult) => unknown, onR?: (e: unknown) => unknown) =>
      Promise.resolve(resolver(ctx)).then(onF, onR),
  });
  return b;
}

const createClientMock = vi.fn(async () => ({
  from: (t: string) => builderFor(serverResolver, t, { insert: sessionInsertMock, update: sessionUpdateMock }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => createClientMock() }));

const createAdminClientMock = vi.fn(() => ({
  from: (t: string) => builderFor(adminResolver, t, { insert: adminInsertMock, update: adminUpdateMock }),
  rpc: (fn: string, args: Record<string, unknown>) => {
    rpcMock(fn, args);
    return Promise.resolve(rpcResolver(fn, args));
  },
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => createAdminClientMock() }));

const { acknowledgeSupportRequest, submitSupportRequest } = await import("./support");

function fd(fields: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
}

const COMPANY_ROW = {
  name: "Acme",
  support_contact_name: "Pat",
  support_contact_phone: "+1222",
  support_contact_email: "pat@acme.co",
};

const recorded = (over: Partial<{ attached: boolean; urgency_raised: boolean; urgency: string }> = {}) => ({
  data: [{ request_id: "req-1", attached: false, urgency_raised: false, urgency: "urgent", ...over }],
  error: null,
});

let errorSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

  getProfileMock.mockResolvedValue({ id: "user-1", company_id: "co-1" });
  dispatchSupportAlertMock.mockResolvedValue({ sms: { ok: true }, email: { ok: true } });

  rpcResolver = (fn) => {
    if (fn === "record_support_request") return recorded();
    if (fn === "claim_support_alert_route") return { data: "company", error: null };
    return { data: null, error: { message: "unknown rpc" } };
  };
  serverResolver = ({ table, op }) => {
    if (table === "support_requests" && op === "insert") return { data: { id: "req-session" }, error: null };
    return { data: null, error: null };
  };
  // Defaults: company lookup returns a routable contact; ack update marks a row.
  adminResolver = ({ table, op }) => {
    if (table === "companies" && op === "select") return { data: COMPANY_ROW, error: null };
    if (table === "support_requests" && op === "insert") return { data: { id: "req-admin" }, error: null };
    if (table === "support_requests" && op === "update") return { data: { id: "req-1" }, error: null };
    if (table === "support_requests" && op === "select") return { data: { delivery_status: {} }, error: null };
    return { data: null, error: null };
  };
});

afterEach(() => {
  errorSpy.mockRestore();
});

describe("submitSupportRequest (M4 -- always record, attach repeats, hourly cap)", () => {
  it("records a new request through the service-role RPC, alerts once, and writes status via the service role", async () => {
    const state = await submitSupportRequest(
      { status: "idle" },
      fd({ stayAnonymous: "false", displayName: " Sam ", urgency: "urgent", contactMethod: " call " })
    );

    expect(state).toEqual({ status: "success" });
    expect(rpcMock).toHaveBeenCalledWith("record_support_request", {
      p_user_id: "user-1",
      p_company_id: "co-1", // from the profile, never the form
      p_contact_display_name: "Sam",
      p_urgency: "urgent",
      p_contact_method: "call",
      p_attach_window_minutes: 10,
    });
    expect(rpcMock).toHaveBeenCalledWith(
      "claim_support_alert_route",
      expect.objectContaining({ p_request_id: "req-1", p_company_id: "co-1", p_kind: "initial", p_limit_per_hour: 3 })
    );
    expect(dispatchSupportAlertMock).toHaveBeenCalledTimes(1);
    expect(dispatchSupportAlertMock.mock.calls[0][1]).toEqual({ route: "company", kind: "initial" });
    expect(adminUpdateMock).toHaveBeenCalledWith("support_requests", { delivery_status: expect.any(Object) });
    // M4: the member's own session never updates the row (UPDATE is revoked).
    expect(sessionUpdateMock).not.toHaveBeenCalled();
    expect(sessionInsertMock).not.toHaveBeenCalled();
  });

  it("attaches a same-urgency repeat within the window: recorded, success, NO second alert", async () => {
    rpcResolver = (fn) => (fn === "record_support_request" ? recorded({ attached: true }) : { data: "company", error: null });

    const state = await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "urgent" }));

    expect(state).toEqual({ status: "success", attached: true });
    expect(rpcMock).toHaveBeenCalledWith("record_support_request", expect.anything());
    expect(rpcMock).not.toHaveBeenCalledWith("claim_support_alert_route", expect.anything());
    expect(dispatchSupportAlertMock).not.toHaveBeenCalled();
    expect(insertMock).not.toHaveBeenCalled();
  });

  it("sends ONE update alert when an attached repeat raises the urgency", async () => {
    rpcResolver = (fn) =>
      fn === "record_support_request"
        ? recorded({ attached: true, urgency_raised: true, urgency: "urgent" })
        : { data: "company", error: null };
    adminResolver = ({ table, op }) => {
      if (table === "companies") return { data: COMPANY_ROW, error: null };
      if (table === "support_requests" && op === "select")
        return { data: { delivery_status: { sms: { ok: true, providerId: "SM-old" }, email: { ok: true } } }, error: null };
      return { data: { id: "req-1" }, error: null };
    };

    const state = await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "urgent" }));

    expect(state).toEqual({ status: "success", attached: true });
    expect(dispatchSupportAlertMock).toHaveBeenCalledTimes(1);
    expect(dispatchSupportAlertMock.mock.calls[0][0]).toMatchObject({ requestId: "req-1", urgency: "urgent" });
    expect(dispatchSupportAlertMock.mock.calls[0][1]).toEqual({ route: "company", kind: "urgency_raised" });
    // The superseded dispatch is kept for the record.
    const written = adminUpdateMock.mock.calls.find((c) => c[0] === "support_requests")?.[1] as {
      delivery_status: { previous: { sms: { providerId: string } }[] };
    };
    expect(written.delivery_status.previous[0].sms.providerId).toBe("SM-old");
  });

  it("routes to the NTITT fallback when the DB says the company's hourly cap is used up", async () => {
    vi.stubEnv("NTITT_FALLBACK_CONTACT_EMAIL", "fallback@ntitt.test");
    rpcResolver = (fn) => (fn === "record_support_request" ? recorded() : { data: "fallback", error: null });

    await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "check_in" }));

    expect(rpcMock).toHaveBeenCalledWith(
      "claim_support_alert_route",
      expect.objectContaining({ p_fallback_available: true })
    );
    expect(dispatchSupportAlertMock.mock.calls[0][1]).toEqual({ route: "fallback", kind: "initial" });
  });

  it("tells the DB when no fallback is configured (so the cap can't route to nobody)", async () => {
    vi.stubEnv("NTITT_FALLBACK_CONTACT_EMAIL", "");
    vi.stubEnv("NTITT_FALLBACK_CONTACT_PHONE", "");
    await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "check_in" }));
    expect(rpcMock).toHaveBeenCalledWith(
      "claim_support_alert_route",
      expect.objectContaining({ p_fallback_available: false })
    );
  });

  it("fails open to the company contact if the route claim errors", async () => {
    rpcResolver = (fn) =>
      fn === "record_support_request" ? recorded() : { data: null, error: { message: "boom" } };

    const state = await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "urgent" }));

    expect(state).toEqual({ status: "success" });
    expect(dispatchSupportAlertMock.mock.calls[0][1]).toEqual({ route: "company", kind: "initial" });
  });

  it("still records (service-role insert) and alerts if the RPC is missing, e.g. code deployed before the migration", async () => {
    rpcResolver = () => ({ data: null, error: { code: "PGRST202", message: "function not found" } });

    const state = await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "urgent" }));

    expect(state).toEqual({ status: "success" });
    expect(adminInsertMock).toHaveBeenCalledWith("support_requests", expect.objectContaining({ user_id: "user-1", company_id: "co-1" }));
    expect(dispatchSupportAlertMock).toHaveBeenCalledTimes(1);
    expect(dispatchSupportAlertMock.mock.calls[0][0]).toMatchObject({ requestId: "req-admin" });
  });

  it("falls back to the member's own session insert if every service-role path fails", async () => {
    rpcResolver = () => {
      throw new Error("rpc down");
    };
    adminResolver = ({ table, op }) => {
      if (table === "support_requests" && op === "insert") return { data: null, error: { message: "down" } };
      if (table === "companies") return { data: COMPANY_ROW, error: null };
      return { data: null, error: null };
    };

    const state = await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "urgent" }));

    expect(state).toEqual({ status: "success" });
    expect(sessionInsertMock).toHaveBeenCalledTimes(1);
    expect(dispatchSupportAlertMock.mock.calls[0][0]).toMatchObject({ requestId: "req-session" });
  });

  it("only reports an error (pointing at the helpline) when the request could not be recorded at all", async () => {
    rpcResolver = () => ({ data: null, error: { message: "down" } });
    adminResolver = () => ({ data: null, error: { message: "down" } });
    serverResolver = () => ({ data: null, error: { message: "down" } });

    const state = await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "urgent" }));

    expect(state.status).toBe("error");
    expect(state.status === "error" && state.message).toMatch(/helpline/i);
    expect(dispatchSupportAlertMock).not.toHaveBeenCalled();
  });

  it("keeps the request even if the company lookup fails (the monitor cron still escalates it)", async () => {
    adminResolver = ({ table }) => {
      if (table === "companies") throw new Error("lookup boom");
      return { data: null, error: null };
    };

    const state = await submitSupportRequest({ status: "idle" }, fd({ stayAnonymous: "true", urgency: "urgent" }));

    expect(state).toEqual({ status: "success" });
    expect(dispatchSupportAlertMock).not.toHaveBeenCalled();
  });
});

describe("acknowledgeSupportRequest (E5 -- POST-only ack)", () => {
  it("marks a request contacted on a valid token and redirects to the contacted result", async () => {
    verifyAckTokenMock.mockResolvedValue(true);

    await acknowledgeSupportRequest(fd({ request: "req-1", token: "good" }));

    expect(verifyAckTokenMock).toHaveBeenCalledWith("req-1", "good");
    expect(updateMock).toHaveBeenCalledWith(expect.objectContaining({ status: "contacted" }));
    expect(redirectMock).toHaveBeenCalledWith("/support/ack?done=contacted");
  });

  it("redirects to 'already' when the request was no longer 'new' (idempotent)", async () => {
    verifyAckTokenMock.mockResolvedValue(true);
    adminResolver = () => ({ data: null, error: null });

    await acknowledgeSupportRequest(fd({ request: "req-1", token: "good" }));

    expect(redirectMock).toHaveBeenCalledWith("/support/ack?done=already");
  });

  it("never touches the DB on an invalid token (the real gate, not the page)", async () => {
    verifyAckTokenMock.mockResolvedValue(false);

    await acknowledgeSupportRequest(fd({ request: "req-1", token: "forged" }));

    expect(updateMock).not.toHaveBeenCalled();
    expect(redirectMock).toHaveBeenCalledWith("/support/ack?done=error");
  });

  it("never touches the DB when the token or id is missing", async () => {
    await acknowledgeSupportRequest(fd({ request: "req-1" }));

    expect(verifyAckTokenMock).not.toHaveBeenCalled();
    expect(updateMock).not.toHaveBeenCalled();
    expect(redirectMock).toHaveBeenCalledWith("/support/ack?done=error");
  });
});
