import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { CardItem, VisualHit } from "../api/types";
import { fromLibrary } from "./format";

/** Whether visual search is switched on in Settings (it is unless turned off). */
export function useVisualFeature(): boolean {
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings, staleTime: 60_000 });
  return settings?.visual_search !== "off";
}

/** Visual search status; kept current by the backend's `visual-status` events. */
export function useVisualStatus() {
  return useQuery({ queryKey: ["visual-status"], queryFn: api.visualStatus, staleTime: Infinity });
}

export const visualFrameUrl = (frame: string) => convertFileSrc(frame, "thumb");

/** A search hit as a card that shows, and plays from, the matching moment. */
export function fromHit(h: VisualHit): CardItem {
  return { ...fromLibrary(h.video), match: { frameUrl: visualFrameUrl(h.frame), atS: h.atS } };
}

/** "about 40 min" for the rest of the indexing. */
export function timeLeft(videos: number, secondsPerVideo: number | null): string | null {
  if (!secondsPerVideo || videos <= 0) return null;
  const min = Math.round((videos * secondsPerVideo) / 60);
  if (min < 1) return "under a minute";
  if (min < 90) return `about ${min} min`;
  return `about ${Math.round(min / 60)} h`;
}

/** Human-readable reason why an enabled indexer is idle with videos left unindexed. */
export function idleIndexReason(s: { offline: number; missing: number; failed: number }): string {
  const plural = (n: number) => `${n.toLocaleString()} ${n === 1 ? "video" : "videos"}`;
  if (s.offline > 0 && s.missing === 0 && s.failed === 0) {
    return "Waiting for videos on drives that aren't connected";
  }
  if (s.missing > 0 && s.offline === 0 && s.failed === 0) {
    return `${plural(s.missing)} missing on disk`;
  }
  if (s.failed > 0 && s.offline === 0 && s.missing === 0) {
    return `${plural(s.failed)} couldn't be read`;
  }
  const parts: string[] = [];
  if (s.missing > 0) parts.push(`${s.missing.toLocaleString()} missing on disk`);
  if (s.failed > 0) parts.push(`${s.failed.toLocaleString()} couldn't be read`);
  if (s.offline > 0) parts.push(`${s.offline.toLocaleString()} on disconnected drives`);
  return parts.length ? parts.join(" · ") : "Checking videos…";
}
