import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("server-only", () => ({}));

const {
  uploadCommunityImage,
  communityImagePath,
  communityImageObjectPath,
  isImageBoundToPost,
  signCommunityImageUrls,
  deleteCommunityImages,
} = await import("./imageUpload");

// A minimal stand-in for the storage client surface these functions touch.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function clientWith(from: () => unknown): any {
  return { storage: { from } };
}

describe("communityImagePath", () => {
  it("returns a bare path unchanged (new rows)", () => {
    expect(communityImagePath("u1/abc.jpg")).toBe("u1/abc.jpg");
  });

  it("strips the public-URL prefix from legacy rows", () => {
    const url =
      "https://proj.supabase.co/storage/v1/object/public/community-images/u1/abc.jpg";
    expect(communityImagePath(url)).toBe("u1/abc.jpg");
  });

  it("keeps a nested folder path intact after the bucket segment", () => {
    const url =
      "https://proj.supabase.co/storage/v1/object/public/community-images/u1/2024/abc.png";
    expect(communityImagePath(url)).toBe("u1/2024/abc.png");
  });

  it("leaves a value with no bucket segment as-is", () => {
    expect(communityImagePath("not-a-community-url")).toBe("not-a-community-url");
  });
});

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const A2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

describe("communityImageObjectPath (H3 -- the path names the post, never the author)", () => {
  it("is posts/{postId}.{ext} for each allowed type", () => {
    expect(communityImageObjectPath(P1, "image/jpeg")).toBe(`posts/${P1}.jpg`);
    expect(communityImageObjectPath(P1, "image/webp")).toBe(`posts/${P1}.webp`);
  });
  it("is null for a type we don't store", () => {
    expect(communityImageObjectPath(P1, "image/svg+xml")).toBeNull();
  });
});

describe("isImageBoundToPost (a post can only have its OWN photo signed)", () => {
  it("accepts the post's own posts/{id} photo", () => {
    expect(isImageBoundToPost(`posts/${P1}.jpg`, { id: P1, authorId: A1 })).toBe(true);
  });
  it("refuses another post's photo -- a forged image_url can't exfiltrate it", () => {
    expect(isImageBoundToPost(`posts/${P2}.jpg`, { id: P1, authorId: A1 })).toBe(false);
  });
  it("accepts a legacy {authorId}/file photo only in the AUTHOR'S folder", () => {
    expect(isImageBoundToPost(`${A1}/x.png`, { id: P1, authorId: A1 })).toBe(true);
    expect(isImageBoundToPost(`${A2}/x.png`, { id: P1, authorId: A1 })).toBe(false);
  });
  it("handles a legacy full public URL the same way", () => {
    const url = `https://proj.supabase.co/storage/v1/object/public/community-images/${A1}/x.png`;
    expect(isImageBoundToPost(url, { id: P1, authorId: A1 })).toBe(true);
  });
  it("refuses traversal, nesting and anything else", () => {
    for (const bad of [`posts/${P1}.jpg/../${P2}.jpg`, `posts/${P1}.svg`, `${A1}/2024/x.png`, "", "x.png", `posts/${P1}`]) {
      expect(isImageBoundToPost(bad, { id: P1, authorId: A1 }), bad).toBe(false);
    }
  });
});

const ref = (stored: string, postId = P1, authorId = A1) => ({ stored, postId, authorId });

describe("signCommunityImageUrls", () => {
  it("signs nothing and makes no request for an empty input", async () => {
    const createSignedUrls = vi.fn();
    const out = await signCommunityImageUrls(clientWith(() => ({ createSignedUrls })), []);
    expect(out.size).toBe(0);
    expect(createSignedUrls).not.toHaveBeenCalled();
  });

  it("maps each stored value to its signed URL", async () => {
    const createSignedUrls = vi.fn(() =>
      Promise.resolve({
        data: [
          { path: `posts/${P1}.jpg`, signedUrl: "https://signed/a", error: null },
          { path: `${A2}/b.png`, signedUrl: "https://signed/b", error: null },
        ],
        error: null,
      })
    );
    const out = await signCommunityImageUrls(clientWith(() => ({ createSignedUrls })), [
      ref(`posts/${P1}.jpg`),
      ref(`${A2}/b.png`, P2, A2),
    ]);
    expect(out.get(`posts/${P1}.jpg`)).toBe("https://signed/a");
    expect(out.get(`${A2}/b.png`)).toBe("https://signed/b");
  });

  it("NEVER signs a reference that isn't bound to its post (M6: no cross-tenant photo via a forged row)", async () => {
    const createSignedUrls = vi.fn(() => Promise.resolve({ data: [], error: null }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const out = await signCommunityImageUrls(clientWith(() => ({ createSignedUrls })), [
      ref(`posts/${P2}.jpg`, P1, A1), // someone else's post photo
      ref(`${A2}/b.png`, P1, A1), // someone else's legacy folder
    ]);
    expect(out.size).toBe(0);
    expect(createSignedUrls).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("normalises a legacy full URL to its path before signing, keyed by the original value", async () => {
    const createSignedUrls = vi.fn(() =>
      Promise.resolve({ data: [{ path: `${A1}/a.jpg`, signedUrl: "https://signed/a", error: null }], error: null })
    );
    const legacy = `https://proj.supabase.co/storage/v1/object/public/community-images/${A1}/a.jpg`;
    const out = await signCommunityImageUrls(clientWith(() => ({ createSignedUrls })), [ref(legacy)]);
    expect(createSignedUrls).toHaveBeenCalledWith([`${A1}/a.jpg`], expect.any(Number));
    expect(out.get(legacy)).toBe("https://signed/a");
  });

  it("de-dupes identical paths into a single sign request", async () => {
    const createSignedUrls = vi.fn(() =>
      Promise.resolve({ data: [{ path: `posts/${P1}.jpg`, signedUrl: "https://signed/a", error: null }], error: null })
    );
    await signCommunityImageUrls(clientWith(() => ({ createSignedUrls })), [ref(`posts/${P1}.jpg`), ref(`posts/${P1}.jpg`)]);
    expect(createSignedUrls).toHaveBeenCalledWith([`posts/${P1}.jpg`], expect.any(Number));
  });

  it("omits references that fail to sign (renders without the image, not a broken link)", async () => {
    const createSignedUrls = vi.fn(() =>
      Promise.resolve({
        data: [
          { path: `posts/${P1}.jpg`, signedUrl: "https://signed/a", error: null },
          { path: `posts/${P2}.png`, signedUrl: null, error: "Object not found" },
        ],
        error: null,
      })
    );
    const out = await signCommunityImageUrls(clientWith(() => ({ createSignedUrls })), [
      ref(`posts/${P1}.jpg`),
      ref(`posts/${P2}.png`, P2),
    ]);
    expect(out.get(`posts/${P1}.jpg`)).toBe("https://signed/a");
    expect(out.has(`posts/${P2}.png`)).toBe(false);
  });

  it("returns an empty map (no throw) when the whole batch errors", async () => {
    const createSignedUrls = vi.fn(() => Promise.resolve({ data: null, error: "denied" }));
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const out = await signCommunityImageUrls(clientWith(() => ({ createSignedUrls })), [ref(`posts/${P1}.jpg`)]);
    expect(out.size).toBe(0);
    err.mockRestore();
  });
});

describe("uploadCommunityImage", () => {
  let upload: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    upload = vi.fn(() => Promise.resolve({ error: null }));
  });

  function fakeFile(type: string, size: number): File {
    return { type, size } as unknown as File;
  }

  it("stores the photo at posts/{postId}.{ext} -- no user id in the path (H3) -- and never overwrites", async () => {
    const res = await uploadCommunityImage(clientWith(() => ({ upload })), P1, fakeFile("image/png", 100));
    expect(res).toEqual({ path: `posts/${P1}.png` });
    expect(upload).toHaveBeenCalledWith(`posts/${P1}.png`, expect.anything(), { contentType: "image/png", upsert: false });
  });

  it("rejects an unsupported type before touching storage", async () => {
    const res = await uploadCommunityImage(clientWith(() => ({ upload })), P1, fakeFile("image/svg+xml", 100));
    expect(res).toEqual({ error: expect.stringContaining("JPEG") });
    expect(upload).not.toHaveBeenCalled();
  });

  it("rejects a file over the size limit before touching storage", async () => {
    const res = await uploadCommunityImage(clientWith(() => ({ upload })), P1, fakeFile("image/jpeg", 6 * 1024 * 1024));
    expect(res).toEqual({ error: expect.stringContaining("5MB") });
    expect(upload).not.toHaveBeenCalled();
  });
});

describe("deleteCommunityImages", () => {
  it("removes each distinct object path, legacy URLs normalised", async () => {
    const remove = vi.fn(() => Promise.resolve({ error: null }));
    const ok = await deleteCommunityImages(clientWith(() => ({ remove })), [
      `posts/${P1}.jpg`,
      `posts/${P1}.jpg`,
      `https://proj.supabase.co/storage/v1/object/public/community-images/${A1}/a.jpg`,
    ]);
    expect(ok).toBe(true);
    expect(remove).toHaveBeenCalledWith([`posts/${P1}.jpg`, `${A1}/a.jpg`]);
  });
  it("makes no request for nothing, and reports a storage failure", async () => {
    const remove = vi.fn(() => Promise.resolve({ error: { message: "down" } }));
    expect(await deleteCommunityImages(clientWith(() => ({ remove })), [])).toBe(true);
    expect(remove).not.toHaveBeenCalled();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await deleteCommunityImages(clientWith(() => ({ remove })), [`posts/${P1}.jpg`])).toBe(false);
    err.mockRestore();
  });
});
