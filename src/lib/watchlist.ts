import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { api, resolveVideoIds } from "../api";
import type { CardItem, Playlist } from "../api/types";
import { toastError, useUi } from "../store";

export const DEFAULT_PLAYLIST_ID = 1;

export function playlistUrl(id: number): string {
  return id === DEFAULT_PLAYLIST_ID ? "/watchlist" : `/watchlist?list=${id}`;
}

export function usePlaylists() {
  return useQuery({
    queryKey: ["playlists"],
    queryFn: api.listPlaylists,
    staleTime: 30_000,
  });
}

export function useWatchlist(playlistId = DEFAULT_PLAYLIST_ID) {
  return useQuery({
    queryKey: ["watchlist", playlistId],
    queryFn: () => api.listWatchlist(playlistId),
  });
}

/** What's on the default Watchlist, for quick "is this already added?" checks. */
export function useWatchlistMembership(playlistId = DEFAULT_PLAYLIST_ID) {
  const { data: items = [] } = useWatchlist(playlistId);
  return useMemo(
    () => ({
      videoIds: new Set(items.flatMap((i) => (i.video ? [i.video.id] : []))),
      folders: new Set(items.flatMap((i) => (i.folder ? [i.folder.path.toLowerCase()] : []))),
    }),
    [items],
  );
}

/** Membership index across every playlist so context menus and pickers can show checkmarks. */
export function usePlaylistMemberships() {
  const { data = [] } = useQuery({
    queryKey: ["playlist-memberships"],
    queryFn: api.playlistMemberships,
    staleTime: 30_000,
  });
  return useMemo(() => {
    const byId = new Map<number, { videoIds: Set<number>; folders: Set<string> }>();
    for (const m of data) {
      byId.set(m.playlistId, {
        videoIds: new Set(m.videoIds),
        folders: new Set(m.folders.map((f) => f.toLowerCase())),
      });
    }
    return {
      hasVideo: (playlistId: number, videoId: number | null | undefined) =>
        videoId != null && (byId.get(playlistId)?.videoIds.has(videoId) ?? false),
      hasFolder: (playlistId: number, path: string) =>
        byId.get(playlistId)?.folders.has(path.toLowerCase()) ?? false,
      playlistsForVideo: (videoId: number | null | undefined): number[] => {
        if (videoId == null) return [];
        const out: number[] = [];
        for (const [pid, sets] of byId) if (sets.videoIds.has(videoId)) out.push(pid);
        return out;
      },
      playlistsForFolder: (path: string): number[] => {
        const lower = path.toLowerCase();
        const out: number[] = [];
        for (const [pid, sets] of byId) if (sets.folders.has(lower)) out.push(pid);
        return out;
      },
    };
  }, [data]);
}

export function invalidateWatchlistQueries(qc: ReturnType<typeof useQueryClient>) {
  qc.invalidateQueries({ queryKey: ["watchlist"] });
  qc.invalidateQueries({ queryKey: ["playlists"] });
  qc.invalidateQueries({ queryKey: ["playlist-memberships"] });
}

/** Add videos (indexing unseen files first) and/or folders to a playlist, with a toast saying what happened. */
export function useAddToWatchlist() {
  const qc = useQueryClient();
  return async ({
    videos = [],
    folders = [],
    playlistId = DEFAULT_PLAYLIST_ID,
    playlistName,
  }: {
    videos?: CardItem[];
    folders?: string[];
    playlistId?: number;
    playlistName?: string;
  }) => {
    try {
      const ids = videos.length ? await resolveVideoIds(videos) : [];
      const added = await api.addToWatchlist(ids, folders, playlistId);
      const asked = ids.length + folders.length;
      const target = playlistId === DEFAULT_PLAYLIST_ID || !playlistName ? "the watchlist" : `“${playlistName}”`;
      useUi
        .getState()
        .toast(
          added === 0
            ? asked === 1
              ? `Already in ${target}`
              : `All of these are already in ${target}`
            : `Added ${added} item${added === 1 ? "" : "s"} to ${target}${added < asked ? ` (${asked - added} already there)` : ""}`,
        );
      invalidateWatchlistQueries(qc);
    } catch (e) {
      toastError(e);
    }
  };
}

export function useRemoveFromWatchlist() {
  const qc = useQueryClient();
  return async (sel: { ids?: number[]; videoIds?: number[]; folders?: string[]; playlistId?: number; playlistName?: string }) => {
    try {
      await api.removeFromWatchlist(sel);
      if (sel.playlistName && sel.playlistId && sel.playlistId !== DEFAULT_PLAYLIST_ID) {
        useUi.getState().toast(`Removed from “${sel.playlistName}”`);
      }
      invalidateWatchlistQueries(qc);
    } catch (e) {
      toastError(e);
    }
  };
}

export function useCreatePlaylist() {
  const qc = useQueryClient();
  return async (name: string): Promise<Playlist | null> => {
    try {
      const created = await api.createPlaylist(name);
      invalidateWatchlistQueries(qc);
      useUi.getState().toast(`Created playlist “${created.name}”`);
      return created;
    } catch (e) {
      toastError(e);
      return null;
    }
  };
}

export function useRenamePlaylist() {
  const qc = useQueryClient();
  return async (id: number, name: string): Promise<boolean> => {
    try {
      await api.renamePlaylist(id, name);
      invalidateWatchlistQueries(qc);
      useUi.getState().toast(`Renamed playlist to “${name.trim()}”`);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };
}

export function useDeletePlaylist() {
  const qc = useQueryClient();
  return async (playlist: Playlist): Promise<boolean> => {
    try {
      await api.deletePlaylist(playlist.id);
      invalidateWatchlistQueries(qc);
      useUi.getState().toast(`Deleted playlist “${playlist.name}”`);
      return true;
    } catch (e) {
      toastError(e);
      return false;
    }
  };
}
