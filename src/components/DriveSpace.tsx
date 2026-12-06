import clsx from "clsx";
import type { Drive } from "../api/types";
import { formatSize } from "../lib/format";

/** From this share of the drive used on, the bar turns amber and says so. */
const ALMOST_FULL = 0.9;

type SpaceSource = Pick<Drive, "label" | "totalBytes" | "freeBytes">;

export function driveSpace(d: SpaceSource) {
  if (d.totalBytes == null || d.freeBytes == null || d.totalBytes <= 0) return null;
  const used = d.totalBytes - d.freeBytes;
  const ratio = Math.min(Math.max(used / d.totalBytes, 0), 1);
  return { used, free: d.freeBytes, total: d.totalBytes, ratio, almostFull: ratio >= ALMOST_FULL };
}

/** How full a drive is: a thin bar, plus a line of text when not `compact`. */
export function DriveSpaceBar({
  drive,
  compact,
  muted,
  captionSuffix,
  className,
}: {
  drive: SpaceSource;
  compact?: boolean;
  muted?: boolean;
  captionSuffix?: string;
  className?: string;
}) {
  const s = driveSpace(drive);
  if (!s) return null;
  const pct = Math.round(s.ratio * 100);
  const summary = `${formatSize(s.free)} free of ${formatSize(s.total)} · ${pct}% used${captionSuffix ? ` (${captionSuffix})` : ""}`;
  return (
    <div className={className} title={summary}>
      <div
        className={clsx("overflow-hidden rounded-full bg-zinc-800", compact ? "h-1" : "h-1.5")}
        role="meter"
        aria-label={`${drive.label} space used`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={pct}
        aria-valuetext={summary}
      >
        <div
          className={clsx(
            "h-full rounded-full transition-[width] duration-300",
            muted
              ? "bg-zinc-500/75"
              : s.almostFull
                ? "bg-gradient-to-r from-amber-500 to-orange-400"
                : "bg-gradient-to-r from-violet-600 to-violet-400",
          )}
          style={{ width: `${pct}%`, minWidth: s.used > 0 ? 3 : 0 }}
        />
      </div>
      {!compact && (
        <div className="mt-1.5 flex justify-between gap-3 text-xs tabular-nums text-subtle">
          <span>
            {formatSize(s.used)} used of {formatSize(s.total)}
            {s.almostFull && !muted && <span className="ml-1.5 font-medium text-amber-300">· Almost full</span>}
            {captionSuffix && <span className="ml-1.5 text-zinc-500">· {captionSuffix}</span>}
          </span>
          <span>{formatSize(s.free)} free</span>
        </div>
      )}
    </div>
  );
}
