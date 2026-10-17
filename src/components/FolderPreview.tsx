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
 * Thumbnail-first folder: a 16:9 preview of the folder's largest video in an amber frame with a
 * folder tab on top, plus subfolder/video count badges. `compact` suits small list-row slots.
 */
export function FolderGraphic({ preview, compact, className }: { preview?: FolderPreview; compact?: boolean; className?: string }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = preview?.thumb ? thumbUrl(preview.thumb) : null;
  const empty = !!preview && preview.videoCount === 0 && preview.folderCount === 0;
  const badge = clsx(
    "flex items-center gap-1 rounded bg-black/70 font-medium tabular-nums text-amber-100",
    compact ? "px-1 text-[10px]" : "px-1.5 py-px text-[11px]",
  );
  return (
    // Full width in grids; the compact version takes its width from the caller (e.g. `w-36`).
    <div className={clsx("relative", compact ? "pt-2" : "w-full pt-3.5", className)}>
      <div
        className={clsx(
          "absolute left-0 top-0 w-[38%] bg-amber-500 transition-colors group-hover:bg-amber-400",
          compact ? "h-3 rounded-t-md" : "h-5 rounded-t-lg",
        )}
      />
      <div
        className={clsx(
          "relative aspect-video overflow-hidden rounded-tl-none border-amber-500 bg-zinc-800 transition-colors group-hover:border-amber-400",
          compact ? "rounded-md border-2" : "rounded-lg border-[3px]",
        )}
      >
        {src && failedSrc !== src ? (
          <img src={src} onError={() => setFailedSrc(src)} className="size-full object-cover" draggable={false} loading="lazy" />
        ) : (
          <div className="flex size-full items-center justify-center text-zinc-600">
            {empty ? (
              <Folder className={clsx("fill-amber-400/10 text-amber-400/40", compact ? "size-6" : "size-9")} strokeWidth={1.5} />
            ) : (
              <Film className={compact ? "size-5" : "size-8"} strokeWidth={1.5} />
            )}
          </div>
        )}
        {!!preview && (preview.videoCount > 0 || preview.folderCount > 0) && (
          <div className={clsx("absolute flex gap-1", compact ? "bottom-1 right-1" : "bottom-1.5 right-1.5")}>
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
