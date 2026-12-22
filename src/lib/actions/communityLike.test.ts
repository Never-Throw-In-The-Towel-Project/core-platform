import { describe, it, expect, vi, beforeEach } from "vitest";

// toggleCommunityLike after the H3 contract migration: members can no longer
// read community_likes.user_id, so the member's session must never select or
// filter on it. The "do I already like this?" lookup uses the service role,
// keyed on the VERIFIED session id; the delete and insert stay on the member's
// session so RLS still decides them.

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/dal", () => ({
  verifySession: vi.fn(() => Promise.resolve({ userId: "member-1" })),
  getProfile: vi.fn(),
}));
const hasFullAccess = vi.fn(async () => true);
vi.mock("@/lib/billing/entitlement", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/lib/billing/entitlement")>();
  return { ...real, hasFullAccess };
});

type Call = { client: "session" | "admin"; op: string; args: unknown[] };
let calls: Call[] = [];
let existingLike: { id: string } | null = null;

function recorder(client: Call["client"]) {
  return {
    from: (table: string) => {
      const builder: Record<string, unknown> = {};
      const record =
        (op: string) =>
        (...args: unknown[]) => {
          calls.push({ client, op: `${table}.${op}`, args });
          return builder;
        };
      Object.assign(builder, {
        select: record("select"),
        eq: record("eq"),
        delete: record("delete"),
        insert: record("insert"),
        maybeSingle: () => Promise.resolve({ data: existingLike, error: null }),
        then: (onF: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(onF),
      });
      return builder;
    },
  };
}

vi.mock("@/lib/supabase/server", () => ({ createClient: async () => recorder("session") }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => recorder("admin") }));

const { toggleCommunityLike } = await import("./community");

const POST = "22222222-2222-4222-8222-222222222222";

function mentionsUserId(call: Call): boolean {
  return call.op.endsWith(".eq") ? call.args[0] === "user_id" : JSON.stringify(call.args).includes("user_id");
}

describe("toggleCommunityLike (H3: members can't read likes.user_id)", () => {
  beforeEach(() => {
    calls = [];
    existingLike = null;
    hasFullAccess.mockResolvedValue(true);
  });

  it("looks up the member's own like with the service role, keyed on the verified session id", async () => {
    await toggleCommunityLike(POST);
    const lookup = calls.filter((c) => c.op === "community_likes.eq");
    expect(lookup[0]).toEqual({ client: "admin", op: "community_likes.eq", args: ["post_id", POST] });
    expect(lookup[1]).toEqual({ client: "admin", op: "community_likes.eq", args: ["user_id", "member-1"] });
  });

  it("likes through the member's session (RLS checks it), as the session user", async () => {
    const res = await toggleCommunityLike(POST);
    expect(res).toEqual({ liked: true });
    const insert = calls.find((c) => c.op === "community_likes.insert");
    expect(insert).toEqual({
      client: "session",
      op: "community_likes.insert",
      args: [{ post_id: POST, user_id: "member-1" }],
    });
  });

  it("unlikes through the member's session, by like id only", async () => {
    existingLike = { id: "like-1" };
    const res = await toggleCommunityLike(POST);
    expect(res).toEqual({ liked: false });
    const sessionCalls = calls.filter((c) => c.client === "session");
    expect(sessionCalls.map((c) => c.op)).toEqual(["community_likes.delete", "community_likes.eq"]);
    expect(sessionCalls[1].args).toEqual(["id", "like-1"]);
  });

  it("never reads or filters likes.user_id through the member's session", async () => {
    await toggleCommunityLike(POST);
    existingLike = { id: "like-1" };
    await toggleCommunityLike(POST);
    const sessionReads = calls.filter((c) => c.client === "session" && !c.op.endsWith(".insert"));
    expect(sessionReads.some(mentionsUserId)).toBe(false);
  });

  it("does nothing without Pro access", async () => {
    hasFullAccess.mockResolvedValue(false);
    expect(await toggleCommunityLike(POST)).toEqual({ liked: false });
    expect(calls).toEqual([]);
  });
});
