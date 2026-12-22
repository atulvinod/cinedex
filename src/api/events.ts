import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { FacesStatus, ScanStatus, VisualStatus } from "./types";

/** Refetch visible data when the backend reports indexing, thumbnail or playback progress. */
export function useBackendEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        qc.invalidateQueries({
          predicate: (q) =>
            !["drives", "subfolders", "settings", "tools", "scan-status", "visual-status", "visual", "faces-status"].includes(q.queryKey[0] as string),
        });
      }, 400);
    };
    const unlisten = Promise.all([
      listen("folder-indexed", refresh),
      listen("media-updated", refresh),
      listen("history-changed", refresh),
      listen<VisualStatus>("visual-status", (e) => {
        qc.setQueryData(["visual-status"], e.payload);
      }),
      // Items added from Explorer's right-click menu.
      listen("watchlist-changed", () => qc.invalidateQueries({ queryKey: ["watchlist"] })),
      listen<FacesStatus>("faces-status", (e) => {
        const prev = qc.getQueryData<FacesStatus>(["faces-status"]);
        qc.setQueryData(["faces-status"], e.payload);
        if (prev && prev.indexed !== e.payload.indexed) {
          qc.invalidateQueries({ queryKey: ["people"] });
        }
      }),
      listen<ScanStatus>("scan-status", (e) => {
        qc.setQueryData(["scan-status"], e.payload);
        // Pick up everything a finished scan added (search results, labels, thumbnails).
        if (!e.payload.active) refresh();
      }),
    ]);
    return () => {
      window.clearTimeout(timer);
      unlisten.then((fns) => fns.forEach((f) => f()));
    };
  }, [qc]);
}
