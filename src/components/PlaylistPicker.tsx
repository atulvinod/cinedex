import clsx from "clsx";
import { Check, ListChecks, ListPlus, Plus } from "lucide-react";
import { useState } from "react";
import type { CardItem, Playlist } from "../api/types";
import {
  DEFAULT_PLAYLIST_ID,
  useAddToWatchlist,
  useCreatePlaylist,
  usePlaylistMemberships,
  usePlaylists,
  useRemoveFromWatchlist,
} from "../lib/watchlist";
import { Button, Modal, Popover, type MenuItem } from "./ui";

/**
 * Floating popover to toggle one or more videos/folders in any playlist,
 * plus an inline field to create a new playlist and immediately add them to it.
 */
export function PlaylistPicker({
  x,
  y,
  videos = [],
  folders = [],
  onClose,
}: {
  x: number;
  y: number;
  videos?: CardItem[];
  folders?: string[];
  onClose: () => void;
}) {
  const { data: playlists = [] } = usePlaylists();
  const memberships = usePlaylistMemberships();
  const add = useAddToWatchlist();
  const remove = useRemoveFromWatchlist();
  const createPlaylist = useCreatePlaylist();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const singleVideo = videos.length === 1 && folders.length === 0 ? videos[0] : null;
  const singleFolder = folders.length === 1 && videos.length === 0 ? folders[0] : null;

  const isIn = (pl: Playlist) => {
    if (singleVideo) return memberships.hasVideo(pl.id, singleVideo.videoId ?? singleVideo.video?.id);
    if (singleFolder) return memberships.hasFolder(pl.id, singleFolder);
    return false;
  };

  const toggle = async (pl: Playlist) => {
    if (busy) return;
    setBusy(true);
    try {
      if (singleVideo && isIn(pl)) {
        const vid = singleVideo.videoId ?? singleVideo.video?.id;
        if (vid != null) await remove({ videoIds: [vid], playlistId: pl.id, playlistName: pl.name });
      } else if (singleFolder && isIn(pl)) {
        await remove({ folders: [singleFolder], playlistId: pl.id, playlistName: pl.name });
      } else {
        await add({ videos, folders, playlistId: pl.id, playlistName: pl.name });
        if (!singleVideo && !singleFolder) onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const createAndAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      const created = await createPlaylist(trimmed);
      if (created) {
        await add({ videos, folders, playlistId: created.id, playlistName: created.name });
        setDraft("");
        if (!singleVideo && !singleFolder) onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Popover x={x} y={y} onClose={onClose} className="w-60 p-1.5 text-sm">
      <div className="px-2 py-1 text-[11px] font-semibold uppercase tracking-wider text-subtle">Playlists</div>
      <div className="max-h-56 overflow-y-auto">
        {playlists.map((pl) => {
          const active = isIn(pl);
          return (
            <button
              key={pl.id}
              type="button"
              disabled={busy}
              onClick={() => toggle(pl)}
              className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-zinc-200 transition-colors hover:bg-zinc-800/90 hover:text-zinc-50 disabled:opacity-50"
            >
              <span
                className={clsx(
                  "flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                  active ? "border-violet-500 bg-violet-600 text-white" : "border-zinc-600",
                )}
              >
                {active && <Check className="size-3" />}
              </span>
              <span className="min-w-0 flex-1 truncate">{pl.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-subtle">{pl.itemCount}</span>
            </button>
          );
        })}
      </div>
      <form onSubmit={createAndAdd} className="mt-1.5 flex items-center gap-1 border-t border-zinc-800 pt-1.5">
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder="New playlist…"
          maxLength={60}
          className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950/70 px-2 py-1 text-xs text-zinc-100 outline-none placeholder:text-subtle focus:border-violet-500/70"
        />
        <button
          type="submit"
          disabled={!draft.trim() || busy}
          className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-violet-600 text-white transition-colors hover:bg-violet-500 disabled:opacity-40"
          title="Create playlist and add"
          aria-label="Create playlist and add"
        >
          <Plus className="size-3.5" />
        </button>
      </form>
    </Popover>
  );
}

/** Modal to create a new playlist or rename an existing one. */
export function PlaylistNameModal({
  title,
  initial = "",
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  initial?: string;
  confirmLabel: string;
  onConfirm: (name: string) => Promise<void> | void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onConfirm(trimmed);
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={() => !busy && onClose()}>
      <form onSubmit={submit}>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="e.g. Weekend Marathons, To Rewatch…"
          maxLength={60}
          className="w-full rounded-xl border border-zinc-700/80 bg-zinc-950/80 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-subtle focus:border-violet-500/80 focus:ring-2 focus:ring-violet-500/20"
        />
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!name.trim() || busy}>
            {confirmLabel}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/**
 * Build a "Add to playlist ›" submenu item for context menus whenever custom playlists exist
 * (or when cross-listing from inside a playlist).
 */
export function buildPlaylistSubmenu({
  playlists,
  excludeId,
  isIn,
  onAdd,
  onRemove,
  multi,
  label = "Add to playlist",
}: {
  playlists: Playlist[];
  excludeId?: number;
  isIn: (playlistId: number) => boolean;
  onAdd: (pl: Playlist) => void;
  onRemove?: (pl: Playlist) => void;
  multi?: boolean;
  label?: string;
}): MenuItem | null {
  const list = playlists.filter((p) => p.id !== excludeId);
  if (list.length === 0) return null;
  return {
    label,
    icon: <ListPlus className="size-3.5" />,
    submenu: list.map((pl) => {
      const present = !multi && isIn(pl.id);
      return {
        label: pl.name,
        icon: present ? <Check className="size-3.5 text-violet-400" /> : pl.id === DEFAULT_PLAYLIST_ID ? <ListChecks className="size-3.5 text-zinc-500" /> : <span className="size-3.5" />,
        onClick: () => (present && onRemove ? onRemove(pl) : onAdd(pl)),
      };
    }),
  };
}
