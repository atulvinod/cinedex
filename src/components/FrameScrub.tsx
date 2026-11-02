import clsx from "clsx";
import { useState } from "react";
import type { LibraryVideo } from "../api/types";
import { useHoverIntent, usePreviewFrames } from "../lib/frames";

/**
 * Hover preview for a thumbnail: after a short rest, moving across it steps through frames of
 * the video. Spread `handlers` on the thumbnail, then render `FrameScrubImages` and
 * `FrameScrubBars` inside it.
 */
export function useFrameScrub(video: LibraryVideo | null | undefined, enabled = true) {
  const [hovering, setHovering] = useState(false);
  const [idx, setIdx] = useState(0);
  const { data: frames, isFetching } = usePreviewFrames(video, useHoverIntent(hovering) && enabled && video?.online !== false);
  const scrubbing = hovering && !!frames?.length;
  return {
    frames: frames ?? [],
    idx,
    scrubbing,
    /** The first preview of a video takes a few seconds to make. */
    loading: hovering && isFetching && !scrubbing,
    /** The frame under the pointer, while scrubbing. */
    frame: scrubbing ? frames![idx] : undefined,
    handlers: {
      onMouseEnter: () => setHovering(true),
      onMouseLeave: () => {
        setHovering(false);
        setIdx(0);
      },
      onMouseMove: (e: React.MouseEvent<HTMLElement>) => {
        if (!frames?.length) return;
        const r = e.currentTarget.getBoundingClientRect();
        setIdx(Math.min(frames.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * frames.length))));
      },
    },
  };
}

type Scrub = ReturnType<typeof useFrameScrub>;

/** The frames, stacked over the thumbnail; only the one under the pointer shows. */
export function FrameScrubImages({ scrub }: { scrub: Scrub }) {
  if (!scrub.scrubbing) return null;
  return (
    <>
      {scrub.frames.map((f, i) => (
        <img
          key={f.url}
          src={f.url}
          className={clsx("absolute inset-0 size-full object-cover", i === scrub.idx ? "opacity-100" : "opacity-0")}
          draggable={false}
        />
      ))}
    </>
  );
}

/** One bar per frame along the bottom: which one is showing, or a pulse while they're made. */
export function FrameScrubBars({ scrub }: { scrub: Scrub }) {
  if (scrub.loading) {
    return (
      <div className="absolute inset-x-2 bottom-1.5 flex animate-pulse gap-[3px]" title="Making preview frames…">
        {[0, 1, 2, 3, 4].map((i) => (
          <div key={i} className="h-[3px] flex-1 rounded-sm bg-white/30" />
        ))}
      </div>
    );
  }
  if (!scrub.scrubbing) return null;
  return (
    <div className="absolute inset-x-2 bottom-1.5 flex gap-[3px]">
      {scrub.frames.map((f, i) => (
        <div key={f.url} className={clsx("h-[3px] flex-1 rounded-sm", i === scrub.idx ? "bg-white" : "bg-white/35")} />
      ))}
    </div>
  );
}
