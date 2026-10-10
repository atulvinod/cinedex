import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, resolveVideoIds } from "../api";
import type { CardItem } from "../api/types";
import { toastError, useUi } from "../store";

export function useWatchlist() {
  return useQuery({ queryKey: ["watchlist"], queryFn: api.listWatchlist });
}

/** What's on the list, for quick "is this already added?" checks. */
export function useWatchlistMembership() {
  const { data: items = [] } = useWatchlist();
  return {
    videoIds: new Set(items.flatMap((i) => (i.video ? [i.video.id] : []))),
    folders: new Set(items.flatMap((i) => (i.folder ? [i.folder.path.toLowerCase()] : []))),
  };
}

/** Add videos (indexing unseen files first) and/or folders, with a toast saying what happened. */
export function useAddToWatchlist() {
  const qc = useQueryClient();
  return async ({ videos = [], folders = [] }: { videos?: CardItem[]; folders?: string[] }) => {
    try {
      const ids = videos.length ? await resolveVideoIds(videos) : [];
      const added = await api.addToWatchlist(ids, folders);
      const asked = ids.length + folders.length;
      useUi
        .getState()
        .toast(
          added === 0
            ? asked === 1
              ? "Already on today's watchlist"
              : "All of these are already on today's watchlist"
            : `Added ${added} item${added === 1 ? "" : "s"} to today's watchlist${added < asked ? ` (${asked - added} already there)` : ""}`,
        );
      qc.invalidateQueries({ queryKey: ["watchlist"] });
    } catch (e) {
      toastError(e);
    }
  };
}

export function useRemoveFromWatchlist() {
  const qc = useQueryClient();
  return async (sel: { ids?: number[]; videoIds?: number[]; folders?: string[] }) => {
    try {
      await api.removeFromWatchlist(sel);
      qc.invalidateQueries({ queryKey: ["watchlist"] });
    } catch (e) {
      toastError(e);
    }
  };
}
