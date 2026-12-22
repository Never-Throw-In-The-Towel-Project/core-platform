import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/dal", () => ({
  requireNtittAdmin: vi.fn(() => Promise.resolve(undefined)),
  verifySession: vi.fn(() => Promise.resolve({ userId: "admin-1" })),
}));

// The session client runs the moderation UPDATE (RLS is the gate) and returns
// only the row id. The image reference is read with the service role (H3:
// image_url isn't member-readable), so it's served by the admin mock below.
let postImageUrl: string | null = null;
let sessionUpdatedRow: { id: string } | null = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => {
    const builder: Record<string, unknown> = {};
    Object.assign(builder, {
      update: () => builder,
      eq: () => builder,
      select: () => builder,
      maybeSingle: () => Promise.resolve({ data: sessionUpdatedRow, error: null }),
      // reports update(...).eq(...) is awaited directly (no select)
      then: (onF: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(onF),
    });
    return { from: () => builder };
  },
}));

// Service role: the image_url read, and the storage delete.
const removeMock = vi.fn(() => Promise.resolve({ error: null }));
const adminSelect = vi.fn(() => ({
  eq: () => ({ maybeSingle: () => Promise.resolve({ data: { image_url: postImageUrl }, error: null }) }),
}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: () => ({ select: adminSelect }),
    storage: { from: () => ({ remove: removeMock }) },
  }),
}));

const { removeCommunityPost } = await import("./communityModeration");

const POST_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function form(): FormData {
  const f = new FormData();
  f.set("postId", POST_ID);
  return f;
}

describe("removeCommunityPost (A4 — purge the moderated photo from storage)", () => {
  beforeEach(() => {
    removeMock.mockClear();
    adminSelect.mockClear();
    sessionUpdatedRow = { id: POST_ID };
  });

  it("deletes the post's image object from community-images on removal", async () => {
    postImageUrl = "u1/abc.jpg";
    const res = await removeCommunityPost({} as never, form());
    expect(res.status).toBe("success");
    expect(removeMock).toHaveBeenCalledWith(["u1/abc.jpg"]);
  });

  it("strips a legacy full URL down to the object path before deleting", async () => {
    postImageUrl = "https://proj.supabase.co/storage/v1/object/public/community-images/u1/2024/x.png";
    await removeCommunityPost({} as never, form());
    expect(removeMock).toHaveBeenCalledWith(["u1/2024/x.png"]);
  });

  it("touches neither the photo nor its row when RLS refused the removal (no row updated)", async () => {
    postImageUrl = "posts/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.jpg";
    sessionUpdatedRow = null;
    await removeCommunityPost({} as never, form());
    expect(adminSelect).not.toHaveBeenCalled();
    expect(removeMock).not.toHaveBeenCalled();
  });

  it("does not call storage delete when the post has no image", async () => {
    postImageUrl = null;
    const res = await removeCommunityPost({} as never, form());
    expect(res.status).toBe("success");
    expect(removeMock).not.toHaveBeenCalled();
  });
});
