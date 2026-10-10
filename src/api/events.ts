import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

/** Refetch visible data when the backend reports indexing, thumbnail or playback progress. */
export function useBackendEvents() {
  const qc = useQueryClient();
  useEffect(() => {
    let timer: number | undefined;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        qc.invalidateQueries({
          predicate: (q) => !["drives", "subfolders", "settings", "tools"].includes(q.queryKey[0] as string),
        });
      }, 400);
    };
    const unlisten = Promise.all([
      listen("folder-indexed", refresh),
      listen("media-updated", refresh),
      listen("history-changed", refresh),
    ]);
    return () => {
      window.clearTimeout(timer);
      unlisten.then((fns) => fns.forEach((f) => f()));
    };
  }, [qc]);
}
