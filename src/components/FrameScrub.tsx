import clsx from "clsx";
import { useEffect, useRef, useState } from "react";
import type { LibraryVideo } from "../api/types";
import { usePreviewFrames } from "../lib/frames";

const HOVER_INTENT_MS = 350;

/**
 * Hover preview for a thumbnail: after a short rest, moving across it steps through frames of
 * the video. Spread `handlers` on the thumbnail, then render `FrameScrubImages` and
 * `FrameScrubBars` inside it.
 *
 * The hover-intent delay lives in a ref so passing the cursor over cards while scrolling causes
 * zero React state updates or re-renders.
 */
export function useFrameScrub(video: LibraryVideo | null | undefined, enabled = true) {
  const [armed, setArmed] = useState(false);
  const [idx, setIdx] = useState(0);
  const timerRef = useRef<number | undefined>(undefined);
  const armedRef = useRef(false);

  useEffect(() => {
    return () => window.clearTimeout(timerRef.current);
  }, []);

  const canScrub = enabled && video?.online !== false;
  const { data: frames, isFetching } = usePreviewFrames(video, armed && canScrub);
  const scrubbing = armed && !!frames?.length;
  return {
    frames: frames ?? [],
    idx,
    scrubbing,
    /** The first preview of a video takes a few seconds to make. */
    loading: armed && isFetching && !scrubbing,
    /** The frame under the pointer, while scrubbing. */
    frame: scrubbing ? frames![idx] : undefined,
    handlers: {
      onMouseEnter: () => {
        if (!canScrub || !video?.durationS) return;
        window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => {
          armedRef.current = true;
          setArmed(true);
        }, HOVER_INTENT_MS);
      },
      onMouseLeave: () => {
        window.clearTimeout(timerRef.current);
        if (armedRef.current) {
          armedRef.current = false;
          setArmed(false);
          setIdx(0);
        }
      },
      onMouseMove: (e: React.MouseEvent<HTMLElement>) => {
        if (!armedRef.current || !frames?.length) return;
        const r = e.currentTarget.getBoundingClientRect();
        const next = Math.min(frames.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * frames.length)));
        setIdx(next);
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
          decoding="async"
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
