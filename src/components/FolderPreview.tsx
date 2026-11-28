import clsx from "clsx";
import { Film, Folder } from "lucide-react";
import { useState } from "react";
import type { FolderPreview } from "../api/types";
import { formatSize, thumbUrl } from "../lib/format";

/** "12 videos · 5.4 GB", "3 folders" or "Empty". */
export function folderMeta(preview?: FolderPreview): string {
  if (!preview) return "";
  if (preview.videoCount > 0) {
    return `${preview.videoCount} video${preview.videoCount === 1 ? "" : "s"} · ${formatSize(preview.totalSize)}`;
  }
  if (preview.folderCount > 0) return `${preview.folderCount} folder${preview.folderCount === 1 ? "" : "s"}`;
  return "Empty";
}

/**
 * Thumbnail-first layered dark folder card: sleek amber-accented folder tab + subtle back-sheet peek
 * behind a 16:9 thumbnail frame, with frosted video/subfolder count badges.
 */
export function FolderGraphic({ preview, compact, className }: { preview?: FolderPreview; compact?: boolean; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = preview?.thumb ? thumbUrl(preview.thumb) : null;
  const empty = !!preview && preview.videoCount === 0 && preview.folderCount === 0;
  const badge = clsx(
    "flex items-center gap-1 rounded-md bg-black/80 font-semibold tabular-nums text-amber-100 ring-1 ring-white/10",
    compact ? "px-1 text-[10px]" : "px-1.5 py-0.5 text-[11px]",
  );
  return (
    // Full width in grids; the compact version takes its width from the caller (e.g. `w-36`).
    <div className={clsx("relative", compact ? "pt-2" : "w-full pt-3", className)}>
      {/* Folder tab */}
      <div
        className={clsx(
          "absolute left-0 top-0 w-[38%] border border-b-0 border-amber-400/45 bg-gradient-to-b from-amber-500/80 to-amber-600/65 transition-colors duration-200 group-hover:border-amber-300/70 group-hover:from-amber-400/90 group-hover:to-amber-500/75",
          compact ? "h-2.5 rounded-t-md" : "h-4 rounded-t-lg",
        )}
      />
      {/* Subtle stacked back-folder lip behind the front cover */}
      {!compact && (
        <div className="pointer-events-none absolute inset-x-1.5 top-1.5 h-3 rounded-t-lg border border-b-0 border-zinc-700/70 bg-zinc-800/80 transition-colors duration-200 group-hover:border-amber-500/35" />
      )}
      <div
        className={clsx(
          "relative aspect-video overflow-hidden rounded-tl-none border border-amber-500/40 bg-gradient-to-br from-zinc-800/90 to-zinc-900 shadow-md shadow-black/35 ring-1 ring-inset ring-white/[0.06] transition-[border-color,box-shadow] duration-200 group-hover:border-amber-400/75 group-hover:shadow-lg group-hover:shadow-black/50",
          compact ? "rounded-md" : "rounded-xl",
        )}
      >
        {src && failedSrc !== src ? (
          <img
            src={src}
            onError={() => setFailedSrc(src)}
            className={clsx(
              "size-full object-cover",
              !compact && "transition-transform duration-300 ease-out group-hover:scale-[1.035]",
            )}
            draggable={false}
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="flex size-full items-center justify-center bg-gradient-to-br from-amber-500/[0.06] via-zinc-900 to-zinc-950 text-subtle">
            {empty ? (
              <Folder className={clsx("fill-amber-400/10 text-amber-400/45", compact ? "size-6" : "size-9")} strokeWidth={1.5} />
            ) : (
              <Film className={clsx("opacity-75", compact ? "size-5" : "size-8")} strokeWidth={1.5} />
            )}
          </div>
        )}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/70 via-black/15 to-transparent" />
        {!!preview && (preview.videoCount > 0 || preview.folderCount > 0) && (
          <div className={clsx("absolute flex gap-1", compact ? "bottom-1 right-1" : "bottom-2 right-2")}>
            {preview.folderCount > 0 && (
              <span className={badge} title={`${preview.folderCount} subfolder${preview.folderCount === 1 ? "" : "s"}`}>
                <Folder className={compact ? "size-2.5" : "size-3"} /> {preview.folderCount}
              </span>
            )}
            {preview.videoCount > 0 && (
              <span className={badge} title={`${preview.videoCount} video${preview.videoCount === 1 ? "" : "s"}`}>
                <Film className={compact ? "size-2.5" : "size-3"} /> {preview.videoCount}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
