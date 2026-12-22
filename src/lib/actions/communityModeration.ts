"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireNtittAdmin, verifySession } from "@/lib/auth/dal";
import { communityImagePath } from "@/lib/community/imageUpload";
import { type RoutineActionState } from "./routineState";

const RemovePostSchema = z.object({
  postId: z.string().uuid(),
  reason: z.string().max(500).optional(),
  reportId: z.string().uuid().optional(),
});

/**
 * "Basic moderation tools for the NTITT admin... so flagged posts can be
 * reviewed and removed quickly" -- gated by requireNtittAdmin(), which
 * redirects anyone else away, including hr_admin (see docs/ARCHITECTURE.md
 * "Community scope": that boundary is deliberate, not an oversight).
 */
export async function removeCommunityPost(
  _prevState: RoutineActionState,
  formData: FormData
): Promise<RoutineActionState> {
  await requireNtittAdmin();
  const session = await verifySession();

  const parsed = RemovePostSchema.safeParse({
    postId: formData.get("postId"),
    reason: formData.get("reason") || undefined,
    reportId: formData.get("reportId") || undefined,
  });

  if (!parsed.success) {
    return { status: "error", message: "Something went wrong. Please try again." };
  }

  // Wrapped in try/catch: createClient() throws synchronously if the
  // URL/key are missing or malformed -- same gap already closed elsewhere.
  try {
    const supabase = await createClient();

    const { data: updated, error } = await supabase
      .from("community_posts")
      .update({
        is_removed: true,
        removed_by: session.userId,
        removed_at: new Date().toISOString(),
        removal_reason: parsed.data.reason ?? null,
      })
      .eq("id", parsed.data.postId)
      // `id` only: the moderation UPDATE policy (RLS) decides whether this
      // admin may remove the post, and a returned row proves it did. The
      // photo reference is read below with the service role, because image_url
      // is not member-readable (security recon H3) -- admins included.
      .select("id")
      .maybeSingle();

    if (error) {
      return { status: "error", message: "Something went wrong removing this post." };
    }

    let removed: { image_url: string | null } | null = null;
    if (updated) {
      const { data: imageRow } = await createAdminClient()
        .from("community_posts")
        .select("image_url")
        .eq("id", updated.id)
        .maybeSingle();
      removed = imageRow as { image_url: string | null } | null;
    }

    // A4 residual: moderation should PURGE the member's photo, not just hide the
    // row. Delete the object from the (private) community-images bucket with the
    // service role -- members (admins included) have no write access to the
    // community-images bucket. Best-effort: the post is
    // already removed, so a storage failure must never fail the action.
    if (removed?.image_url) {
      try {
        const admin = createAdminClient();
        const { error: removeError } = await admin.storage
          .from("community-images")
          .remove([communityImagePath(removed.image_url)]);
        if (removeError) {
          console.error("[removeCommunityPost] image delete failed", removeError);
        }
      } catch (e) {
        console.error("[removeCommunityPost] image delete threw", e);
      }
    }

    if (parsed.data.reportId) {
      await supabase
        .from("community_reports")
        .update({ resolved: true, resolved_by: session.userId, resolved_at: new Date().toISOString() })
        .eq("id", parsed.data.reportId);
    }
  } catch {
    return { status: "error", message: "Something went wrong removing this post." };
  }

  revalidatePath("/community", "layout");
  return { status: "success" };
}

const DismissReportSchema = z.object({ reportId: z.string().uuid() });

/** Marks a report resolved without removing the post -- e.g. reviewed and found not to need action. */
export async function dismissCommunityReport(
  _prevState: RoutineActionState,
  formData: FormData
): Promise<RoutineActionState> {
  await requireNtittAdmin();
  const session = await verifySession();

  const parsed = DismissReportSchema.safeParse({ reportId: formData.get("reportId") });
  if (!parsed.success) {
    return { status: "error", message: "Something went wrong. Please try again." };
  }

  // Wrapped in try/catch: createClient() throws synchronously if the
  // URL/key are missing or malformed -- same gap already closed elsewhere.
  try {
    const supabase = await createClient();
    const { error } = await supabase
      .from("community_reports")
      .update({ resolved: true, resolved_by: session.userId, resolved_at: new Date().toISOString() })
      .eq("id", parsed.data.reportId);

    if (error) {
      return { status: "error", message: "Something went wrong. Please try again." };
    }
  } catch {
    return { status: "error", message: "Something went wrong. Please try again." };
  }

  revalidatePath("/community", "layout");
  return { status: "success" };
}
