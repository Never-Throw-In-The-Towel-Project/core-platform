import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

// Every side effect the job can have is mocked so a test can prove it never ran.
const createAdminClient = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient }));

const fetchAllRows = vi.fn();
vi.mock("@/lib/supabase/fetchAll", () => ({ fetchAllRows }));

const startAppTrial = vi.fn();
vi.mock("@/lib/billing/trial", () => ({ startAppTrial }));

const getUserEmail = vi.fn();
const sendGrandfatherEmail = vi.fn();
vi.mock("@/lib/billing/notifications", () => ({ getUserEmail, sendGrandfatherEmail }));

const { GET } = await import("./route");

const SECRET = "cron-secret-test";

function req(query = "", auth: string | null = `Bearer ${SECRET}`): NextRequest {
  const headers = new Headers();
  if (auth) headers.set("authorization", auth);
  return new NextRequest(`https://app.test/api/jobs/grandfather-existing-members${query}`, { headers });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CRON_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.test");
  createAdminClient.mockReturnValue({});
  fetchAllRows.mockResolvedValue([{ id: "u1" }]);
  startAppTrial.mockResolvedValue({ ok: true });
  getUserEmail.mockResolvedValue("member@example.test");
  sendGrandfatherEmail.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("grandfather job — L3: off unless GRANDFATHER_ENABLED is exactly 'true'", () => {
  it("404s with a valid CRON_SECRET when the flag is unset, granting and emailing nobody", async () => {
    vi.stubEnv("GRANDFATHER_ENABLED", undefined);
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(createAdminClient).not.toHaveBeenCalled();
    expect(startAppTrial).not.toHaveBeenCalled();
    expect(sendGrandfatherEmail).not.toHaveBeenCalled();
  });

  it("also blocks the read-only dry run while disabled", async () => {
    vi.stubEnv("GRANDFATHER_ENABLED", "");
    const res = await GET(req("?dryRun=1"));
    expect(res.status).toBe(404);
    expect(fetchAllRows).not.toHaveBeenCalled();
  });

  it.each(["1", "yes", "TRUE", "True", " true", "false"])("treats %j as disabled", async (value) => {
    vi.stubEnv("GRANDFATHER_ENABLED", value);
    const res = await GET(req());
    expect(res.status).toBe(404);
    expect(startAppTrial).not.toHaveBeenCalled();
  });

  it("answers 404 before auth, so a disabled job doesn't reveal itself to an unauthenticated caller", async () => {
    vi.stubEnv("GRANDFATHER_ENABLED", undefined);
    const res = await GET(req("", null));
    expect(res.status).toBe(404);
  });

  it("still requires the CRON_SECRET bearer when enabled", async () => {
    vi.stubEnv("GRANDFATHER_ENABLED", "true");
    const res = await GET(req("", "Bearer wrong-secret-xxxx"));
    expect(res.status).toBe(401);
    expect(startAppTrial).not.toHaveBeenCalled();
  });

  it("runs when enabled and authorised", async () => {
    vi.stubEnv("GRANDFATHER_ENABLED", "true");
    const res = await GET(req());
    expect(res.status).toBe(200);
    expect(startAppTrial).toHaveBeenCalledWith({ userId: "u1", companyId: expect.any(String), role: "employee" });
    expect(sendGrandfatherEmail).toHaveBeenCalledTimes(1);
    expect(await res.json()).toMatchObject({ ok: true, granted: 1, emailed: 1 });
  });
});
