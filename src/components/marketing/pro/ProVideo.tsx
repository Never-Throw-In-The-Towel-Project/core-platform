"use client";

import { useEffect, useRef, useState } from "react";

/**
 * The /pro hero film: a click-to-play YouTube facade. Renders only a poster +
 * play button until pressed, so the hero's LCP stays a single image and no
 * YouTube JS/cookies load for visitors who never press play. Plays from
 * youtube-nocookie.com (privacy-enhanced mode; already in the CSP frame-src).
 *
 * Poster: tries maxresdefault (1280x720, true 16:9) and falls back to
 * hqdefault (always present, 4:3 letterboxed -- object-cover crops the bars)
 * when a video has no maxres frame. Plain <img> for the same reason as
 * components/YouTubeEmbed.tsx: no next/image remotePatterns for YouTube.
 */
export function ProVideo({ youtubeId, title }: { youtubeId: string; title: string }) {
  const [playing, setPlaying] = useState(false);
  const [poster, setPoster] = useState<"maxresdefault" | "hqdefault">("maxresdefault");
  const imgRef = useRef<HTMLImageElement>(null);

  // YouTube serves a 120x90 grey placeholder (HTTP 200, not a 404) when a video
  // has no maxres frame. The server-rendered <img> can finish loading before
  // hydration attaches onLoad/onError, so also inspect it once on mount.
  function checkPoster(img: HTMLImageElement | null) {
    if (!img || poster !== "maxresdefault" || !img.complete) return;
    if (img.naturalWidth === 0 || img.naturalWidth <= 120) setPoster("hqdefault");
  }
  useEffect(() => {
    checkPoster(imgRef.current);
    // Mount-only: later loads are handled by onLoad/onError below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="relative aspect-video w-full overflow-hidden border border-ink-hairline bg-black">
      {playing ? (
        <iframe
          src={`https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&playsinline=1`}
          title={title}
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          className="absolute inset-0 h-full w-full"
        />
      ) : (
        <button
          type="button"
          onClick={() => setPlaying(true)}
          aria-label={`Play video: ${title}`}
          className="group absolute inset-0 flex h-full w-full items-center justify-center"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            src={`https://img.youtube.com/vi/${youtubeId}/${poster}.jpg`}
            alt=""
            onLoad={(e) => checkPoster(e.currentTarget)}
            onError={() => setPoster("hqdefault")}
            className="site-photo absolute inset-0 h-full w-full object-cover"
          />
          <span className="absolute inset-0 bg-brand-background/25 transition-colors group-hover:bg-brand-background/10" aria-hidden />
          <span
            className="relative flex h-20 w-20 items-center justify-center rounded-full bg-brand-accent text-brand-accent-foreground transition-transform group-hover:scale-105 sm:h-24 sm:w-24"
            aria-hidden
          >
            <svg viewBox="0 0 24 24" className="ml-1 h-8 w-8 sm:h-10 sm:w-10" fill="currentColor">
              <path d="M8 5.5v13l11-6.5z" />
            </svg>
          </span>
        </button>
      )}
    </div>
  );
}
