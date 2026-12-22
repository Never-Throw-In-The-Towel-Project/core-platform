/**
 * Security recon H3: an anonymous community author must not be identifiable.
 *
 * The member's own session (RLS) decides WHICH posts and comments are shown,
 * but must never be asked for who wrote them: the contract migration revokes
 * member SELECT on user_id / identity_override / image_url, and a request for
 * them would then fail the whole feed. The identities are read with the service
 * role, only for rows the session returned.
 *
 * These tests give the session and the service role DIFFERENT data, so a row
 * leaking in from the service-role side (which ignores RLS) shows up as a
 * failure, and they record every column the session asks for.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;
type Recorded = { table: string; select: string; filters: string[] };

function makeClient(tables: Record<string, Row[]>, log: Recorded[]) {
  return {
    from(table: string) {
      const rec: Recorded = { table, select: "", filters: [] };
      log.push(rec);
      let rows = [...(tables[table] ?? [])];
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: (cols: string) => ((rec.select = cols), b),
        eq: (col: string, v: unknown) => (rec.filters.push(col), (rows = rows.filter((r) => r[col] === undefined || r[col] === v)), b),
        in: (col: string, vs: unknown[]) => (rec.filters.push(col), (rows = rows.filter((r) => vs.includes(r[col]))), b),
        not: (col: string) => (rec.filters.push(col), b),
        order: () => b,
        limit: () => b,
        range: (from: number, to: number) => Promise.resolve({ data: rows.slice(from, to + 1), error: null }),
        then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
          Promise.resolve({ data: rows, error: null }).then(onF, onR),
      });
      return b;
    },
    storage: {
      from: () => ({
        createSignedUrls: (paths: string[]) =>
          Promise.resolve({ data: paths.map((p) => ({ path: p, signedUrl: `https://signed/${p}`, error: null })), error: null }),
      }),
    },
  };
}

const AUTHOR = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";

let sessionLog: Recorded[];
let adminLog: Recorded[];
let sessionTables: Record<string, Row[]>;
let adminTables: Record<string, Row[]>;

vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => makeClient(adminTables, adminLog) }));

const { getPosts, getCommentsForPosts, MEMBER_POST_COLUMNS, MEMBER_COMMENT_COLUMNS } = await import("./queries");

const IDENTIFYING = ["user_id", "identity_override", "image_url", "removed_by", "removal_reason", "*"];

function sessionColumnsAsked(table: string): string[] {
  return sessionLog
    .filter((r) => r.table === table)
    .flatMap((r) => [...r.select.split(",").map((c) => c.trim()), ...r.filters])
    .filter(Boolean);
}

beforeEach(() => {
  sessionLog = [];
  adminLog = [];
  // What RLS lets THIS member see: post P1 only, and only comment c1.
  sessionTables = {
    community_posts: [{ id: P1, body: "anon post", shared_badge_key: null, created_at: new Date().toISOString() }],
    community_comments: [{ id: "c1", post_id: P1, parent_comment_id: null, body: "visible reply" }],
    companies: [{ id: "co", name: "Acme" }],
  };
  // Everything, as the service role sees it.
  adminTables = {
    community_posts: [
      { id: P1, user_id: AUTHOR, image_url: `posts/${P1}.jpg`, identity_override: "anonymous" },
      { id: P2, user_id: OTHER, image_url: null, identity_override: null },
    ],
    community_comments: [
      { id: "c1", post_id: P1, user_id: AUTHOR },
      { id: "c2", post_id: P1, user_id: OTHER }, // removed / not visible to this member
    ],
    community_likes: [
      { id: "l1", post_id: P1, user_id: OTHER },
      { id: "l2", post_id: P1, user_id: "viewer" },
    ],
    profiles: [
      { id: AUTHOR, display_name: "Calm Otter", full_name: "Jane Realname", community_identity_preference: "full_name", company_id: "co" },
      { id: OTHER, display_name: "Bright Fox", full_name: "Sam Other", community_identity_preference: "full_name", company_id: "co" },
    ],
  };
});

const session = () => makeClient(sessionTables, sessionLog) as unknown as Parameters<typeof getPosts>[0];

describe("getPosts (H3)", () => {
  it("never asks the member's session for an identifying column", async () => {
    await getPosts(session(), { scope: "global", board: "feed", viewerUserId: "viewer" });
    const asked = sessionColumnsAsked("community_posts");
    expect(asked.length).toBeGreaterThan(0);
    for (const col of asked) expect(MEMBER_POST_COLUMNS as readonly string[], col).toContain(col);
    for (const bad of IDENTIFYING) expect(asked).not.toContain(bad);
    // Likes are not read through the member's session at all.
    expect(sessionLog.some((r) => r.table === "community_likes")).toBe(false);
  });

  it("shows only what the session (RLS) returned, and keeps an anonymous author anonymous", async () => {
    const posts = await getPosts(session(), { scope: "global", board: "feed", viewerUserId: "viewer" });
    expect(posts.map((p) => p.id)).toEqual([P1]); // P2 exists, but RLS didn't return it
    expect(posts[0].authorDisplayName).toBe("Calm Otter"); // the per-post anonymous override wins
    expect(posts[0].likeCount).toBe(2);
    expect(posts[0].likedByViewer).toBe(true);
    expect(posts[0].image_url).toBe(`https://signed/posts/${P1}.jpg`);
    const serialized = JSON.stringify(posts);
    for (const leak of [AUTHOR, "Jane Realname", "identity_override", "user_id"]) {
      expect(serialized).not.toContain(leak);
    }
  });

  it("reads identities with the service role ONLY for the ids the session returned", async () => {
    await getPosts(session(), { scope: "global", board: "feed", viewerUserId: "viewer" });
    const identityRead = adminLog.find((r) => r.table === "community_posts");
    expect(identityRead?.filters).toEqual(["id"]);
  });

  it("does not sign a photo that isn't the post's own (forged image_url)", async () => {
    adminTables.community_posts[0].image_url = `posts/${P2}.jpg`;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const posts = await getPosts(session(), { scope: "global", board: "feed", viewerUserId: "viewer" });
    expect(posts[0].image_url).toBeNull();
    warn.mockRestore();
  });
});

describe("getCommentsForPosts (H3)", () => {
  it("never asks the member's session for an identifying column", async () => {
    await getCommentsForPosts(session(), [P1]);
    const asked = sessionColumnsAsked("community_comments");
    expect(asked.length).toBeGreaterThan(0);
    for (const col of asked) expect(MEMBER_COMMENT_COLUMNS as readonly string[], col).toContain(col);
    for (const bad of IDENTIFYING) expect(asked).not.toContain(bad);
    expect(sessionLog.some((r) => r.table === "community_posts")).toBe(false);
  });

  it("shows only the comments RLS returned; the post author's own reply inherits the post's anonymity", async () => {
    const map = await getCommentsForPosts(session(), [P1]);
    const thread = map.get(P1) ?? [];
    expect(thread.map((c) => c.id)).toEqual(["c1"]); // c2 is never shown
    expect(thread[0].authorDisplayName).toBe("Calm Otter"); // not "Jane Realname"
    expect(JSON.stringify(thread)).not.toContain(AUTHOR);
  });
});
