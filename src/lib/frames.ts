import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../api";
import type { LibraryVideo } from "../api/types";

export interface PreviewFrame {
  url: string;
  atS: number;
}

/**
 * A video's preview frames, made the first time they're asked for (a few seconds with ffmpeg)
 * and cached after that. `enabled` defers the request, e.g. until the pointer has rested on a card.
 */
export function usePreviewFrames(video: LibraryVideo | null | undefined, enabled = true) {
  const id = video?.id;
  return useQuery({
    queryKey: ["frames", id],
    queryFn: async (): Promise<PreviewFrame[]> =>
      (await api.previewFrames(id!)).map((f) => ({ url: convertFileSrc(f.name, "thumb"), atS: f.atS })),
    enabled: enabled && id != null && !!video?.online && !!video?.durationS,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: false,
  });
}

/** True once the pointer has rested on the element for `delay` ms, until it leaves. */
export function useHoverIntent(hovering: boolean, delay = 350) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!hovering) return setReady(false);
    const t = setTimeout(() => setReady(true), delay);
    return () => clearTimeout(t);
  }, [hovering, delay]);
  return ready;
}

/** True once `key` has stayed the same for `delay` ms (e.g. the selection stopped moving). */
export function useSettled(key: unknown, delay = 400) {
  const [settled, setSettled] = useState<unknown>(undefined);
  useEffect(() => {
    const t = setTimeout(() => setSettled(key), delay);
    return () => clearTimeout(t);
  }, [key, delay]);
  return settled === key;
}
