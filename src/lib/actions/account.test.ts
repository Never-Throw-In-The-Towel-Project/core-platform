import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));

const verifySession = vi.fn(() => Promise.resolve({ userId: "u1", email: "u1@test" }));
vi.mock("@/lib/auth/dal", () => ({ verifySession }));

// Shared call log so we can assert ORDER across Stripe and the auth delete.
const calls: string[] = [];
const endStripeBillingForUser = vi.fn(
  async (): Promise<{ ok: true; hadCustomer: boolean } | { ok: false; reason: string }> => {
    calls.push("endStripeBilling");
    return { ok: true, hadCustomer: true };
  }
);
vi.mock("@/lib/billing/erasure", () => ({ endStripeBillingForUser }));

const deleteUser = vi.fn(async () => {
  calls.push("deleteUser");
  return { error: null };
});
// The member's own community photo references (H3: paths no longer carry the
// user id, so they're found through the member's posts before those cascade).
let ownImages: { image_url: string }[] = [{ image_url: "posts/p1.jpg" }];
const photoUserFilter: string[] = [];
const chain = () => ({
  update: () => ({ eq: async () => ({ error: null }) }),
  delete: () => ({ eq: async () => ({ error: null }) }),
  select: () => ({
    eq: (_col: string, uid: string) => {
      photoUserFilter.push(uid);
      return { not: async () => ({ data: ownImages, error: null }) };
    },
  }),
});
const removePhotos = vi.fn(async (paths: string[]) => {
  calls.push(`deletePhotos:${paths.join(",")}`);
  return { error: null as null | { message: string } };
});
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    from: chain,
    storage: { from: () => ({ remove: removePhotos }) },
    auth: { admin: { deleteUser } },
  }),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { signOut: async () => ({}) } }) }));

const { redirect } = await import("next/navigation");
const { deleteAccount } = await import("./account");
const { initialRoutineState } = await import("./routineState");

function confirmed(): FormData {
  const f = new FormData();
  f.set("confirm", "DELETE");
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  calls.length = 0;
  photoUserFilter.length = 0;
  ownImages = [{ image_url: "posts/p1.jpg" }];
});

describe("deleteAccount — H2: Stripe billing ends before the account is erased", () => {
  it("cancels Stripe billing BEFORE deleting the auth user, then signs out to /login", async () => {
    await deleteAccount(initialRoutineState, confirmed());
    expect(endStripeBillingForUser).toHaveBeenCalledWith("u1");
    expect(calls).toEqual(["endStripeBilling", "deletePhotos:posts/p1.jpg", "deleteUser"]);
    expect(redirect).toHaveBeenCalledWith("/login?deleted=1");
  });

  it("deletes the member's community photos (found through their own posts) before the account", async () => {
    ownImages = [
      { image_url: "posts/p1.jpg" },
      { image_url: "https://proj.supabase.co/storage/v1/object/public/community-images/u1/old.png" },
    ];
    await deleteAccount(initialRoutineState, confirmed());
    expect(photoUserFilter).toEqual(["u1"]);
    expect(calls).toEqual(["endStripeBilling", "deletePhotos:posts/p1.jpg,u1/old.png", "deleteUser"]);
  });

  it("still deletes the account when the photo delete fails (logged, never blocks the member's right)", async () => {
    removePhotos.mockImplementationOnce(async (paths: string[]) => {
      calls.push(`deletePhotos:${paths.join(",")}`);
      return { error: { message: "storage down" } };
    });
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await deleteAccount(initialRoutineState, confirmed());
    expect(calls).toEqual(["endStripeBilling", "deletePhotos:posts/p1.jpg", "deleteUser"]);
    expect(redirect).toHaveBeenCalledWith("/login?deleted=1");
    err.mockRestore();
  });

  it("ABORTS (account kept, nothing deleted) when Stripe billing can't be stopped", async () => {
    endStripeBillingForUser.mockImplementationOnce(async () => {
      calls.push("endStripeBilling");
      return { ok: false, reason: "stripe_failed" };
    });
    const res = await deleteAccount(initialRoutineState, confirmed());
    expect(res.status).toBe("error");
    expect(res.status === "error" && res.message).toMatch(/couldn't cancel your subscription/i);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(redirect).not.toHaveBeenCalled();
  });

  it("acts only on the SESSION user, never a form-supplied id", async () => {
    const f = confirmed();
    f.set("userId", "someone-else");
    await deleteAccount(initialRoutineState, f);
    expect(endStripeBillingForUser).toHaveBeenCalledWith("u1");
    expect(deleteUser).toHaveBeenCalledWith("u1");
  });

  it("does nothing at all without the typed DELETE confirmation", async () => {
    const res = await deleteAccount(initialRoutineState, new FormData());
    expect(res.status).toBe("error");
    expect(endStripeBillingForUser).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });
});
