import clsx from "clsx";
import type { CSSProperties } from "react";
import { useUi } from "../store";
import { useCardWidth } from "./VideoGrid";

/** A single shimmering placeholder block. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden="true" style={style} className={clsx("shimmer rounded", className)} />;
}

/** Skeleton for a grid or list of videos, matching the user's current view mode and card size. */
export function VideoGridSkeleton({ count = 12, layout }: { count?: number; layout?: "grid" | "list" }) {
  const viewMode = useUi((s) => s.viewMode);
  const cardWidth = useCardWidth();
  const mode = layout ?? viewMode;

  if (mode === "list") {
    return (
      <div aria-busy="true" aria-label="Loading videos" className="overflow-hidden rounded-lg border border-zinc-800/80">
        <div className="grid grid-cols-[1fr_5rem_4.5rem_5rem_minmax(6rem,14rem)_2rem] gap-3 border-b border-zinc-800 bg-zinc-900/60 px-3 py-2 text-xs font-medium text-subtle">
          <span>Name</span>
          <span className="text-right">Duration</span>
          <span>Quality</span>
          <span className="text-right">Size</span>
          <span>Tags</span>
          <span />
        </div>
        {Array.from({ length: count }, (_, i) => (
          <div
            key={i}
            className="grid grid-cols-[1fr_5rem_4.5rem_5rem_minmax(6rem,14rem)_2rem] items-center gap-3 border-b border-zinc-800/60 px-3 py-1.5 last:border-0"
          >
            <div className="flex min-w-0 items-center gap-3">
              <Skeleton className="aspect-video w-20 shrink-0 rounded" />
              <div className="min-w-0 flex-1 space-y-2">
                <Skeleton className="h-3.5 w-3/5" />
                <Skeleton className="h-3 w-28" />
              </div>
            </div>
            <Skeleton className="ml-auto h-3.5 w-12" />
            <Skeleton className="h-3.5 w-10" />
            <Skeleton className="ml-auto h-3.5 w-14" />
            <div className="flex gap-1.5">
              <Skeleton className="h-4 w-12 rounded-full" />
              <Skeleton className="h-4 w-14 rounded-full" />
            </div>
            <span />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      aria-busy="true"
      aria-label="Loading videos"
      className="grid gap-x-4 gap-y-5"
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))` }}
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i}>
          <Skeleton className="aspect-video w-full rounded-[10px]" />
          <div className="mt-2 h-[38px] space-y-2 px-0.5">
            <Skeleton className="h-3.5 w-4/5" />
            <Skeleton className="h-3 w-1/2" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Skeleton for folder tiles in Browse. */
export function FolderGridSkeleton({ count = 6, layout }: { count?: number; layout?: "grid" | "list" }) {
  const viewMode = useUi((s) => s.viewMode);
  const cardWidth = useCardWidth();
  const mode = layout ?? viewMode;

  if (mode === "list") {
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-2">
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="flex items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2">
            <Skeleton className="h-7 w-12 shrink-0 rounded" />
            <Skeleton className="h-3.5 flex-1" />
            <Skeleton className="h-3 w-12 shrink-0" />
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      className="grid gap-x-4 gap-y-3"
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))` }}
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col items-center p-2 pb-2.5">
          <Skeleton className="aspect-[16/11] w-full rounded-xl" />
          <Skeleton className="mt-2.5 h-3.5 w-3/4" />
          <Skeleton className="mt-1.5 h-3 w-1/2" />
        </div>
      ))}
    </div>
  );
}

/** Skeleton for NamedPeople cards on the People page. */
export function PersonCardsSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading people"
      className="grid gap-4"
      style={{ gridTemplateColumns: "repeat(auto-fill, minmax(380px, 1fr))" }}
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col gap-3.5 rounded-[18px] border border-zinc-800 bg-zinc-900/60 p-[18px]">
          <div className="flex items-center gap-5">
            <Skeleton className="size-[128px] shrink-0 rounded-full" />
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-5 w-36" />
              <Skeleton className="h-3.5 w-48" />
              <Skeleton className="h-3.5 w-20 rounded-full" />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-1.5">
            <Skeleton className="aspect-video w-full rounded-md" />
            <Skeleton className="aspect-video w-full rounded-md" />
            <Skeleton className="aspect-video w-full rounded-md" />
          </div>
          <div className="space-y-1.5">
            <div className="flex justify-between">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-3 w-20" />
            </div>
            <Skeleton className="h-1.5 w-full rounded-full" />
          </div>
          <div className="flex gap-2">
            <Skeleton className="h-9 flex-1 rounded-[10px]" />
            <Skeleton className="h-9 w-16 rounded-[10px]" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Skeleton for circular face grids on the People page. */
export function FaceGridSkeleton({ count = 18, size = 136 }: { count?: number; size?: number }) {
  return (
    <div
      aria-busy="true"
      aria-label="Loading people"
      className="grid gap-2"
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${size + 32}px, 1fr))` }}
    >
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="flex flex-col items-center gap-2 px-1 py-2.5">
          <Skeleton className="rounded-full" style={{ width: size, height: size }} />
          <Skeleton className="h-3.5 w-24" />
          <Skeleton className="h-3 w-14" />
        </div>
      ))}
    </div>
  );
}
