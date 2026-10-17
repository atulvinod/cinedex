import { convertFileSrc } from "@tauri-apps/api/core";
import type { CardItem, LibraryVideo, VideoFile } from "../api/types";

export function formatDuration(s: number | null | undefined): string {
  if (s == null || !isFinite(s)) return "";
  const total = Math.round(s);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export function formatSize(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

export function resolutionLabel(w: number | null, h: number | null): string | null {
  if (!w || !h) return null;
  // Width-based so letterboxed encodes (e.g. 1920x800) still read as 1080p.
  if (w >= 3800) return "4K";
  if (w >= 2500) return "1440p";
  if (w >= 1900) return "1080p";
  if (w >= 1260) return "720p";
  return `${h}p`;
}

export function relativeTime(iso: string | null): string {
  if (!iso) return "";
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.floor(diff / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function progressOf(v: LibraryVideo | null): number | null {
  if (!v || v.lastPositionS == null || !v.durationS) return null;
  return Math.min(1, v.lastPositionS / v.durationS);
}

/** URL for the custom `thumb` protocol registered in the Rust backend. */
export function thumbUrl(fingerprint: string): string {
  return convertFileSrc(`${fingerprint}.jpg`, "thumb");
}

export function thumbSrc(v: LibraryVideo | null): string | null {
  return v?.thumb ? thumbUrl(v.fingerprint) : null;
}

export function fromFile(f: VideoFile): CardItem {
  return {
    key: f.path,
    name: f.name,
    path: f.path,
    videoId: f.video?.id ?? null,
    video: f.video,
    subtitles: f.subtitles,
    source: "folder",
    size: f.size,
    created: f.created,
    mtime: f.mtime,
  };
}

export function fromLibrary(v: LibraryVideo): CardItem {
  return {
    key: `v${v.id}`,
    name: v.filename,
    path: v.path,
    videoId: v.id,
    video: v,
    subtitles: [],
    source: "library",
    size: v.size,
    created: v.created,
    mtime: v.mtime,
  };
}

export function folderName(path: string): string {
  const parts = path.split("\\").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** Long running times, e.g. "2h 14m" or "45m". */
export function formatTotalDuration(s: number): string {
  const mins = Math.round(s / 60);
  const h = Math.floor(mins / 60);
  return h > 0 ? `${h}h ${mins % 60}m` : `${mins}m`;
}
