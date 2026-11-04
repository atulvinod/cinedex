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
