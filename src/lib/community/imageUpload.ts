import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

// createClient() is typed with a schema union ("public" | "private") since
// it takes a runtime schema parameter -- storage access doesn't care which
// one the caller picked, so accept either, same pattern as
// src/lib/dashboard/aggregates.ts.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnySupabaseClient = SupabaseClient<any, any>;

const BUCKET = "community-images";
const MAX_BYTES = 5 * 1024 * 1024; // 5 MiB, matches the storage.buckets file_size_limit in the Phase 9 migration
const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const EXTENSION_BY_TYPE: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

// The bucket is private (A4): member photos are visible only to signed-in
// members, served as short-lived signed URLs minted at read time rather than
// permanent public links. One hour comfortably outlives a feed render/scroll
// while keeping any leaked URL's usable window small.
const SIGNED_URL_TTL_SECONDS = 60 * 60;

// image_url stores the object PATH, so the result carries the path (not a URL).
export type ImageUploadResult = { path: string } | { error: string };

/**
 * The object path a post's photo is stored at: `posts/{postId}.{ext}`.
 *
 * Security recon H3/M6. The path used to start with the AUTHOR'S user id
 * (`{userId}/{uuid}.ext`), so the image path of an anonymous post gave its
 * author away. It now names the POST, which every viewer of the post already
 * knows, so it reveals nothing. Tying the path to the post id is also what lets
 * signCommunityImageUrls refuse a forged image_url: a post can only ever have
 * its own photo signed (see isImageBoundToPost).
 */
export function communityImageObjectPath(postId: string, contentType: string): string | null {
  const extension = EXTENSION_BY_TYPE[contentType];
  return extension ? `posts/${postId}.${extension}` : null;
}

/**
 * Uploads a Community post photo for a post that is about to be inserted with
 * id `postId` (the action generates the id first, so the path can name it).
 *
 * `admin` MUST be the service-role client: the `posts/` namespace has no member
 * write policy, so a member can't plant or overwrite a file there over the
 * Storage API. Type and size are validated here, before anything is stored.
 *
 * Returns the stored object PATH (not a URL): the bucket is private (A4), so a
 * permanent public URL doesn't exist -- the feed signs the path at read time.
 */
export async function uploadCommunityImage(
  admin: AnySupabaseClient,
  postId: string,
  file: File
): Promise<ImageUploadResult> {
  if (!ALLOWED_TYPES.has(file.type)) {
    return { error: "Photos must be JPEG, PNG, WebP, or GIF." };
  }
  if (file.size > MAX_BYTES) {
    return { error: "Photos must be under 5MB." };
  }

  const path = communityImageObjectPath(postId, file.type);
  if (!path) return { error: "Photos must be JPEG, PNG, WebP, or GIF." };

  const { error: uploadError } = await admin.storage
    .from(BUCKET)
    // upsert: false -- a post id is a fresh random uuid, so an existing object
    // at this path means something is wrong; never overwrite it.
    .upload(path, file, { contentType: file.type, upsert: false });

  if (uploadError) {
    // Log the real Storage cause (e.g. "Bucket not found") -- the friendly
    // message alone left operators with no signal to debug from.
    console.error("[uploadCommunityImage] storage upload failed", uploadError);
    return { error: "Something went wrong uploading that photo. Please try again." };
  }

  return { path };
}

/**
 * The object path for a stored community image reference. Rows written after A4
 * store the bare path; rows written before it stored a full public URL
 * (`.../community-images/{path}`). Accept either by stripping everything up to
 * and including the bucket segment, so read-time signing works uniformly even if
 * a legacy row escaped the backfill.
 */
export function communityImagePath(stored: string): string {
  const marker = `/${BUCKET}/`;
  const idx = stored.indexOf(marker);
  return idx === -1 ? stored : stored.slice(idx + marker.length);
}

const NEW_PATH = /^posts\/([0-9a-f-]{36})\.(jpg|png|webp|gif)$/;
const LEGACY_PATH = /^([0-9a-f-]{36})\/[^/]+$/;

/**
 * Whether a post's stored image reference really is THAT post's photo.
 *
 * Signing runs with the service role (members no longer need a read policy on
 * the bucket -- M6), so the server must not sign whatever path a row names:
 * a member could insert a post whose image_url points at another company's
 * photo and get it signed for themselves. A reference is honoured only when
 *   - it is `posts/{thisPostId}.{ext}` (every upload since H3), or
 *   - it is a legacy `{authorId}/{file}` path in the post AUTHOR'S own folder
 *     (uploads before H3, which the old storage policy confined to the
 *     uploader's folder).
 */
export function isImageBoundToPost(stored: string, post: { id: string; authorId: string }): boolean {
  const path = communityImagePath(stored);
  const fresh = NEW_PATH.exec(path);
  if (fresh) return fresh[1] === post.id;
  const legacy = LEGACY_PATH.exec(path);
  if (legacy) return legacy[1] === post.authorId;
  return false;
}

export type ImageRef = { stored: string; postId: string; authorId: string };

/**
 * Batch-sign the photos of posts the VIEWER IS ALREADY ALLOWED TO SEE.
 *
 * Callers pass only refs taken from posts the member's own RLS-scoped session
 * returned, so RLS still decides which photos a member can see -- including a
 * company-only post's photo staying inside that company, and a removed post's
 * photo no longer being served (M6). `admin` is the service-role client; a ref
 * that isn't bound to its post (isImageBoundToPost) is never signed.
 *
 * Returns a Map keyed by the ORIGINAL stored value (a path or a legacy URL) so
 * callers can look up straight from the row's image_url. References that fail to
 * sign are omitted, so a post whose image can't be signed renders without the
 * image instead of a broken/forbidden link.
 */
export async function signCommunityImageUrls(
  admin: AnySupabaseClient,
  refs: ImageRef[]
): Promise<Map<string, string>> {
  const signed = new Map<string, string>();

  // De-dupe by object path, but remember every stored value that maps to each
  // path so a single sign result populates all of them.
  const pathToStored = new Map<string, string[]>();
  for (const ref of refs) {
    if (!isImageBoundToPost(ref.stored, { id: ref.postId, authorId: ref.authorId })) {
      console.warn("[signCommunityImageUrls] refusing an image not bound to its post", { postId: ref.postId });
      continue;
    }
    const path = communityImagePath(ref.stored);
    const list = pathToStored.get(path);
    if (list) list.push(ref.stored);
    else pathToStored.set(path, [ref.stored]);
  }
  if (pathToStored.size === 0) return signed;

  const { data, error } = await admin.storage
    .from(BUCKET)
    .createSignedUrls(Array.from(pathToStored.keys()), SIGNED_URL_TTL_SECONDS);

  if (error || !data) {
    console.error("[signCommunityImageUrls] batch sign failed", error);
    return signed;
  }

  for (const entry of data) {
    if (entry.error || !entry.signedUrl || !entry.path) continue;
    for (const value of pathToStored.get(entry.path) ?? []) {
      signed.set(value, entry.signedUrl);
    }
  }
  return signed;
}

/**
 * Delete stored community photos (service role). Used when a member deletes
 * their account: their posts go with the account, and so must the photos --
 * nothing would reference them afterwards, but they'd still be stored.
 * Returns whether storage confirmed the delete.
 */
export async function deleteCommunityImages(admin: AnySupabaseClient, storedValues: string[]): Promise<boolean> {
  const paths = Array.from(new Set(storedValues.map(communityImagePath)));
  if (paths.length === 0) return true;
  const { error } = await admin.storage.from(BUCKET).remove(paths);
  if (error) {
    console.error("[deleteCommunityImages] delete failed", error);
    return false;
  }
  return true;
}
