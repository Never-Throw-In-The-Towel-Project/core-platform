import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getContentItem } from "@/lib/content/queries";
import { getContentResumeState } from "@/lib/content/progress";
import { contentAssetSignedUrl } from "@/lib/content/brain";
import { VimeoWatch } from "@/components/content/VimeoWatch";
import type { ContentItem } from "@/types/database";
import { formatDuration } from "@/lib/format/duration";
import { requireFullAccess } from "@/lib/billing/entitlement";

/**
 * The watch/read page a Content Library row opens into. Renders the media by
 * type off the content_items spine (docs/CONTENT_PLATFORM_STRATEGY.md): a
 * Vimeo player for video, the image itself for image, an inline frame + open
 * link for a document. Channel visibility is enforced by the content_items
 * RLS policy -- an item the viewer isn't entitled to see simply isn't found.
 */
export default async function ContentItemPage({ params }: { params: Promise<{ id: string }> }) {
  // Re-check on every navigation, not just in the shared layout (security recon L6).
  await requireFullAccess();
  const { id } = await params;

  // Wrapped in try/catch: createClient() throws synchronously if the URL/key
  // are missing or malformed -- treated the same as "not found", since either
  // way there's nothing to safely render here.
  let item: ContentItem | null = null;
  let mediaUrl: string | null = null;
  try {
    const supabase = await createClient();
    item = await getContentItem(supabase, id);
    if (item) {
      if (item.external_url) {
        mediaUrl = item.external_url;
      } else if (item.asset_path) {
        // content-assets is private (20261110000000); sign the stored object
        // path at read time for this authenticated member.
        mediaUrl = await contentAssetSignedUrl(supabase, item.asset_path);
      }
    }
  } catch {
    item = null;
  }

  if (!item) {
    notFound();
  }

  const duration = formatDuration(item.duration_seconds);

  // For video, look up this member's saved resume position (private, own-rows —
  // see lib/content/progress.ts). Null for non-video or a never-watched item.
  const resume = item.type === "video" && item.vimeo_id ? await getContentResumeState(item.id) : null;

  return (
    <main className="mx-auto max-w-3xl px-6 py-10">
      <Link
        href="/content"
        className="-my-3 inline-block py-3 text-[11px] font-extrabold uppercase tracking-[0.16em] text-muted transition-colors hover:text-foreground"
      >
        ← Training
      </Link>

      {item.type === "video" && item.vimeo_id ? (
        <div className="mt-6 aspect-video w-full overflow-hidden border-2 border-foreground">
          <VimeoWatch
            contentItemId={item.id}
            vimeoId={item.vimeo_id}
            vimeoHash={item.vimeo_hash}
            title={item.title}
            initialPositionSeconds={resume?.positionSeconds ?? 0}
            initialCompleted={resume?.completed ?? false}
          />
        </div>
      ) : item.type === "image" && mediaUrl ? (
        <div className="mt-6 border-2 border-foreground">
          {/* eslint-disable-next-line @next/next/no-img-element -- remote Storage asset, not a local/optimizable image */}
          <img src={mediaUrl} alt={item.title} className="w-full" />
        </div>
      ) : mediaUrl ? (
        <div className="mt-6">
          <div className="aspect-video w-full overflow-hidden border-2 border-foreground">
            <iframe src={mediaUrl} title={item.title} className="h-full w-full" />
          </div>
          <a
            href={mediaUrl}
            target="_blank"
            rel="noreferrer"
            className="mt-3 inline-block bg-brand-accent px-5 py-2.5 text-sm font-extrabold uppercase tracking-wide text-brand-accent-foreground transition-colors hover:opacity-90"
          >
            Open ↗
          </a>
        </div>
      ) : item.type === "text" ? null : (
        // Only a genuine media item that failed to resolve is "unavailable"; a
        // text item carries no media by design — its words are the content.
        <p className="mt-6 text-sm text-muted">This content isn’t available to view right now.</p>
      )}

      <h1 className="mt-6 text-2xl font-extrabold leading-tight tracking-tight break-words sm:text-3xl">{item.title}</h1>
      {/* For a text item the summary IS the piece (a quote / daily prompt), so it
          reads as prose; for media it's a short caption under the player. */}
      {item.summary &&
        (item.type === "text" ? (
          <div className="mt-4 whitespace-pre-line text-lg leading-relaxed break-words text-foreground">{item.summary}</div>
        ) : (
          <p className="mt-3 text-muted">{item.summary}</p>
        ))}
      {(item.tags.length > 0 || duration) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {item.tags.map((tag) => (
            <span
              key={tag}
              className="border border-rule-border px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted"
            >
              {tag}
            </span>
          ))}
          {duration && <span className="text-xs text-muted">{duration}</span>}
        </div>
      )}
    </main>
  );
}
