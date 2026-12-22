import { describe, it, expect, vi, beforeEach } from "vitest";
import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";

vi.mock("server-only", () => ({}));

// The replay store: an in-memory stand-in for public.claim_auth_hook_webhook_id /
// release_auth_hook_webhook_id (their SQL behaviour is asserted in the migration
// harness, supabase/tests/assertions.sql section 39).
const seen = new Set<string>();
let rpcFailure: { message: string } | null = null;
const rpc = vi.fn(async (fn: string, args: { p_webhook_id: string }) => {
  if (rpcFailure) return { data: null, error: rpcFailure };
  if (fn === "claim_auth_hook_webhook_id") {
    if (seen.has(args.p_webhook_id)) return { data: false, error: null };
    seen.add(args.p_webhook_id);
    return { data: true, error: null };
  }
  if (fn === "release_auth_hook_webhook_id") {
    seen.delete(args.p_webhook_id);
    return { data: null, error: null };
  }
  throw new Error(`unexpected rpc ${fn}`);
});
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc }) }));

const sendBrandedEmail = vi.fn();
vi.mock("@/lib/email/brevo", () => ({ sendBrandedEmail }));

const { POST } = await import("./route");

const KEY = Buffer.from("test-hook-signing-key-32-bytes!!");
const SECRET = `v1,whsec_${KEY.toString("base64")}`;
const BODY = JSON.stringify({
  user: { email: "member@example.test" },
  email_data: { token_hash: "th", email_action_type: "magiclink", redirect_to: "", site_url: "" },
});

function signed(id: string, body = BODY): NextRequest {
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", KEY).update(`${id}.${ts}.${body}`).digest("base64");
  return new NextRequest("https://app.test/api/auth/send-email", {
    method: "POST",
    body,
    headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  seen.clear();
  rpcFailure = null;
  vi.stubEnv("SUPABASE_AUTH_HOOK_SECRET", SECRET);
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://app.test");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  sendBrandedEmail.mockResolvedValue({ ok: true });
});

describe("auth send-email hook — webhook-id replay guard", () => {
  it("sends once for a new webhook-id", async () => {
    const res = await POST(signed("msg_1"));
    expect(res.status).toBe(200);
    expect(sendBrandedEmail).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith("claim_auth_hook_webhook_id", { p_webhook_id: "msg_1" });
  });

  it("does NOT send again when the same signed request is replayed inside the window", async () => {
    await POST(signed("msg_1"));
    const replay = await POST(signed("msg_1"));
    expect(replay.status).toBe(200);
    expect(sendBrandedEmail).toHaveBeenCalledTimes(1);
  });

  it("treats a different webhook-id as a new delivery", async () => {
    await POST(signed("msg_1"));
    await POST(signed("msg_2"));
    expect(sendBrandedEmail).toHaveBeenCalledTimes(2);
  });

  it("releases the claim when sending fails, so a retry of the same delivery still sends", async () => {
    sendBrandedEmail.mockResolvedValueOnce({ ok: false, error: "brevo down" });
    const first = await POST(signed("msg_1"));
    expect(first.status).toBe(500);
    expect(rpc).toHaveBeenCalledWith("release_auth_hook_webhook_id", { p_webhook_id: "msg_1" });

    const retry = await POST(signed("msg_1"));
    expect(retry.status).toBe(200);
    expect(sendBrandedEmail).toHaveBeenCalledTimes(2);
  });

  it("never touches the replay store for an unsigned or forged request", async () => {
    const forged = new NextRequest("https://app.test/api/auth/send-email", {
      method: "POST",
      body: BODY,
      headers: { "webhook-id": "msg_x", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" },
    });
    const res = await POST(forged);
    expect(res.status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    expect(sendBrandedEmail).not.toHaveBeenCalled();
  });

  it("fails OPEN with an alertable log when the guard is unavailable, so auth email keeps working", async () => {
    rpcFailure = { message: "relation does not exist" };
    const res = await POST(signed("msg_1"));
    expect(res.status).toBe(200);
    expect(sendBrandedEmail).toHaveBeenCalledTimes(1);
    const logged = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0]));
    expect(logged.some((l) => l.includes('"event":"auth_hook_replay_guard_unavailable"'))).toBe(true);
  });
});
