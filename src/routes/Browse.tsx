import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowUp, Captions, Check, ChevronRight, Copy, ExternalLink, Folder, FolderOpen, ListChecks, ListPlus, ListX, Loader2, MoreHorizontal, Pencil, ScanSearch, Star, Tags, Trash2, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import type { CardItem, FolderEntry, FolderPreview } from "../api/types";
import { browseUrl } from "../components/Sidebar";
import { DeleteDialog } from "../components/DeleteDialog";
import { DeleteFoldersDialog } from "../components/DeleteFoldersDialog";
import { QuickFilter, matchesFilter } from "../components/QuickFilter";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { FolderGraphic, folderMeta } from "../components/FolderPreview";
import { TagPeopleFoldersDialog } from "../components/PersonPicker";
import { PlaylistPicker, buildPlaylistSubmenu } from "../components/PlaylistPicker";
import { RenameDialog } from "../components/RenameDialog";
import { FolderGridSkeleton, Skeleton, VideoGridSkeleton } from "../components/Skeleton";
import { SortMenu } from "../components/SortMenu";
import { ViewModeToggle } from "../components/ViewModeToggle";
import { Button, ContextMenu, EmptyState, Modal } from "../components/ui";
import { playItem, useCardWidth, VideoGrid } from "../components/VideoGrid";
import { dragOutHandler } from "../lib/drag";
import { formatSize, formatTotalDuration, fromFile, thumbUrl } from "../lib/format";
import { sortFolders, sortVideos } from "../lib/sort";
import {
  DEFAULT_PLAYLIST_ID,
  useAddToWatchlist,
  usePlaylistMemberships,
  usePlaylists,
  useRemoveFromWatchlist,
  useWatchlistMembership,
} from "../lib/watchlist";
import { toastError, useUi } from "../store";
import { middleClickTab, useTabs } from "../tabs";

function Breadcrumbs({ path }: { path: string }) {
  const parts = path.split("\\").filter(Boolean);
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives, staleTime: 15_000 });
  // Show the drive's name on the first segment, e.g. "Media (D:)".
  const drive = drives.find((d) => d.path.slice(0, 2).toUpperCase() === parts[0]?.toUpperCase());
  const label = (p: string, i: number) => (i === 0 && drive ? `${drive.label} (${p.toUpperCase()})` : p);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-0.5 text-sm">
      {parts.map((p, i) => {
        const target = parts.slice(0, i + 1).join("\\") + (i === 0 ? "\\" : "");
        const last = i === parts.length - 1;
        return (
          <span key={target} className="flex items-center gap-0.5">
            {i > 0 && <ChevronRight className="size-3.5 text-subtle" />}
            <Link
              to={browseUrl(target)}
              className={clsx("rounded px-1.5 py-0.5", last ? "font-semibold text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100")}
            >
              {label(p, i)}
            </Link>
          </span>
        );
      })}
    </div>
  );
}

function TagFoldersDialog({
  folders,
  defaultRecursive,
  onDone,
  onClose,
}: {
  folders: string[];
  defaultRecursive: boolean;
  onDone?: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [recursive, setRecursive] = useState(defaultRecursive);
  const [busy, setBusy] = useState(false);
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const [chosen, setChosen] = useState<number[]>([]);
  const [newName, setNewName] = useState("");

  const run = async () => {
    setBusy(true);
    try {
      let ids = chosen;
      if (newName.trim()) ids = [...ids, (await api.createTag(newName.trim())).id];
      const n = await api.tagFolders(folders, ids, recursive);
      toast(n ? `Tagged ${n} video${n === 1 ? "" : "s"}` : "No videos found to tag");
      qc.invalidateQueries();
      onDone?.();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={folders.length === 1 ? "Tag every video in this folder" : `Tag every video in ${folders.length} folders`}
      onClose={onClose}
    >
      <div className="mb-3 max-h-20 overflow-y-auto text-xs text-subtle">
        {folders.map((f) => (
          <div key={f} className="truncate" title={f}>
            {f}
          </div>
        ))}
      </div>
      <div className="mb-3 flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
        {tags.map((t) => {
          const on = chosen.includes(t.id);
          return (
            <button
              key={t.id}
              onClick={() => setChosen(on ? chosen.filter((c) => c !== t.id) : [...chosen, t.id])}
              className={clsx("rounded-full border px-2.5 py-0.5 text-xs", on ? "text-white" : "border-zinc-700 text-zinc-400 hover:text-zinc-200")}
              style={on ? { backgroundColor: t.color, borderColor: t.color } : undefined}
            >
              {t.name}
            </button>
          );
        })}
      </div>
      <input
        value={newName}
        onChange={(e) => setNewName(e.target.value)}
        placeholder="…or create a new tag"
        className="mb-3 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm outline-none focus:border-violet-500"
      />
      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} className="accent-violet-500" />
        Include subfolders
      </label>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || (!chosen.length && !newName.trim())} onClick={run}>
          {busy && <Loader2 className="size-4 animate-spin" />} {busy ? "Tagging…" : "Apply tags"}
        </Button>
      </div>
    </Modal>
  );
}

function FolderTile({
  folder,
  preview,
  layout,
  selected,
  selecting,
  onSelect,
  onOpen,
  onContextMenu,
  flash,
}: {
  folder: FolderEntry;
  preview?: FolderPreview;
  layout: "grid" | "list";
  selected: boolean;
  /** Briefly highlighted after arriving via "Open containing folder". */
  flash?: boolean;
  /** Some folder is selected, so a plain click selects instead of opening. */
  selecting: boolean;
  onSelect: (e: React.MouseEvent) => void;
  onOpen: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
}) {
  const meta = folderMeta(preview);
  const checkbox = (className: string) => (
    <button
      onClick={(e) => {
        e.stopPropagation();
        onSelect(e);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      title={selected ? "Deselect" : "Select"}
      className={clsx(
        "flex items-center justify-center rounded border transition-opacity",
        selected ? "border-violet-500 bg-violet-600 text-white" : "border-zinc-500 bg-zinc-900 hover:border-zinc-300",
        selected || selecting ? "opacity-100" : "opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100",
        className,
      )}
    >
      {selected && <Check className="size-3.5" />}
    </button>
  );
  const handlers = {
    role: "button",
    "data-key": folder.path,
    "data-nav": "folder",
    tabIndex: -1,
    title: folder.path,
    ...middleClickTab(browseUrl(folder.path)),
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      onContextMenu(e);
    },
    onClick: (e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.ctrlKey || e.shiftKey || selecting) onSelect(e);
      else onOpen();
    },
    onDoubleClick: onOpen,
  };

  if (layout === "grid") {
    return (
      <div
        {...handlers}
        className={clsx(
          "group relative flex cursor-pointer flex-col items-center rounded-xl border p-2 pb-2.5 text-center outline-none transition-shadow duration-500 focus-visible:ring-2 focus-visible:ring-violet-400",
          flash && "ring-2 ring-violet-500 ring-offset-2 ring-offset-zinc-950",
          selected ? "border-violet-500/70 bg-violet-600/20" : "border-transparent hover:bg-zinc-800/50",
        )}
      >
        {checkbox("absolute left-3.5 top-8 z-10 size-5")}
        <FolderGraphic preview={preview} />
        <div className={clsx("mt-2 line-clamp-2 w-full text-sm leading-snug", selected ? "text-violet-100" : "text-zinc-200")}>
          {folder.name}
        </div>
        {meta && <div className="mt-0.5 text-xs text-subtle">{meta}</div>}
      </div>
    );
  }

  return (
    <div
      {...handlers}
      className={clsx(
        "group flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-left text-sm outline-none transition-shadow duration-500 focus-visible:ring-2 focus-visible:ring-violet-400",
        flash && "ring-2 ring-violet-500 ring-offset-2 ring-offset-zinc-950",
        selected
          ? "border-violet-500/70 bg-violet-600/20 text-violet-100"
          : "border-zinc-800/80 bg-zinc-900/50 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800/60",
      )}
    >
      {/* Small preview (or folder icon), with the checkbox over it on hover or while selecting. */}
      <span className="relative flex h-7 w-12 shrink-0 items-center justify-center">
        {preview?.thumb ? (
          <img
            src={thumbUrl(preview.thumb)}
            className={clsx("size-full rounded object-cover", (selected || selecting) && "opacity-40")}
            draggable={false}
            loading="lazy"
          />
        ) : (
          <Folder className={clsx("size-5 fill-amber-400/20 text-amber-400/80", (selected || selecting) && "opacity-0")} />
        )}
        {checkbox("absolute left-0 top-1/2 size-5 -translate-y-1/2")}
      </span>
      <span className="min-w-0 flex-1 truncate">{folder.name}</span>
      {meta && <span className="shrink-0 text-xs text-subtle">{meta}</span>}
    </div>
  );
}

function FolderBulkBar({
  count,
  total,
  hasPlaylists,
  onSelectAll,
  onTag,
  onPeople,
  onWatchlist,
  onDelete,
  onClear,
}: {
  count: number;
  total: number;
  hasPlaylists: boolean;
  onSelectAll: () => void;
  onTag: () => void;
  onPeople: () => void;
  onWatchlist: (e: React.MouseEvent) => void;
  onDelete: () => void;
  onClear: () => void;
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      className="animate-bar-in surface-overlay fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-zinc-700/80 bg-zinc-900/95 p-1.5 pl-3 backdrop-blur-xl"
    >
      <span className="mr-1.5 inline-flex items-center rounded-lg bg-violet-500/15 px-2.5 py-1 text-xs font-semibold text-violet-200">
        {count} folder{count === 1 ? "" : "s"} selected
      </span>
      {count < total && (
        <Button variant="ghost" onClick={onSelectAll}>
          Select all
        </Button>
      )}
      <Button variant="ghost" onClick={onWatchlist} title={hasPlaylists ? "Add folders to a playlist" : "Add to watchlist"}>
        <ListPlus className="size-4" /> {hasPlaylists ? "Playlists" : "Watchlist"}
      </Button>
      <Button variant="ghost" onClick={onPeople}>
        <Users className="size-4" /> People…
      </Button>
      <Button variant="primary" onClick={onTag}>
        <Tags className="size-4" /> Tag videos…
      </Button>
      <button
        onClick={onDelete}
        className="ml-1 rounded-md p-1.5 text-zinc-400 hover:bg-red-500/15 hover:text-red-300"
        title="Delete the selected folders"
      >
        <Trash2 className="size-4" />
      </button>
      <button onClick={onClear} className="ml-1 rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" title="Clear selection (Esc)">
        <X className="size-4" />
      </button>
    </div>
  );
}


export function Browse() {
  const cardWidth = useCardWidth();
  const [params] = useSearchParams();
  const path = params.get("path") ?? "";
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { key: sortKey, dir: sortDir } = useUi((s) => s.sorts.folder);
  const [tagDialog, setTagDialog] = useState<{ folders: string[]; recursive: boolean } | null>(null);
  const [peopleDialog, setPeopleDialog] = useState<{ folders: string[]; recursive: boolean } | null>(null);
  const [subMenu, setSubMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [deletingFolders, setDeletingFolders] = useState<string[] | null>(null);
  const addToWatchlist = useAddToWatchlist();
  const removeFromWatchlist = useRemoveFromWatchlist();
  const watchlist = useWatchlistMembership();
  const { data: playlists = [] } = usePlaylists();
  const memberships = usePlaylistMemberships();
  const [playlistPicker, setPlaylistPicker] = useState<{ x: number; y: number; folders: string[] } | null>(null);
  const [renamingSub, setRenamingSub] = useState<string | null>(null);
  const [deletingSub, setDeletingSub] = useState<string | null>(null);
  // Type-to-filter for this folder's contents; starts over in each folder.
  const [filter, setFilter] = useState("");
  useEffect(() => setFilter(""), [path]);
  const [actionsMenu, setActionsMenu] = useState<{ x: number; y: number } | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);
  useEffect(() => setCopiedPath(false), [path]);

  // Folder selection (Ctrl/Shift-click or checkboxes), separate from the video selection.
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const folderAnchor = useRef<string | null>(null);
  const videoSelectionSize = useUi((s) => s.selection.size);
  const clearFolders = () => {
    setSelectedFolders([]);
    folderAnchor.current = null;
  };
  // Reset when navigating, and keep only one kind of selection active at a time.
  useEffect(clearFolders, [path]);
  useEffect(() => {
    if (videoSelectionSize > 0) clearFolders();
  }, [videoSelectionSize]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && clearFolders();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const { data, error, isLoading } = useQuery({
    queryKey: ["dir", path],
    queryFn: () => api.listDir(path),
    enabled: !!path,
  });
  const { data: favorites = [] } = useQuery({ queryKey: ["favorites"], queryFn: api.listFavorites });
  const { data: previews = [] } = useQuery({
    queryKey: ["folder-previews", data?.path, data?.folders.length],
    queryFn: () => api.folderPreviews(data!.folders.map((f) => f.path)),
    enabled: !!data?.folders.length,
  });
  const previewByPath = new Map(previews.map((p) => [p.path.toLowerCase(), p]));
  const viewMode = useUi((s) => s.viewMode);

  // Arriving via "Go to folder" / "Open containing folder": highlight that video or folder
  // and scroll it into view, once.
  const select = params.get("select")?.toLowerCase();
  const setSelection = useUi((s) => s.setSelection);
  const handledSelect = useRef<string | null>(null);
  const [flashFolder, setFlashFolder] = useState<string | null>(null);
  useEffect(() => {
    if (!data || !select || handledSelect.current === select) return;
    const file = data.videos.find((v) => v.path.toLowerCase() === select);
    const folder = file ? undefined : data.folders.find((f) => f.path.toLowerCase() === select);
    if (folder) {
      handledSelect.current = select;
      // Folders aren't selected (that would enter selection mode); just flash the tile.
      setFlashFolder(folder.path);
      const t = setTimeout(() => {
        document.querySelector(`[data-key="${CSS.escape(folder.path)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
      });
      const clear = setTimeout(() => setFlashFolder(null), 2500);
      return () => {
        clearTimeout(t);
        clearTimeout(clear);
      };
    }
    if (!file) return;
    handledSelect.current = select;
    const item = fromFile(file);
    // Deferred so it lands after the app clears the selection on navigation.
    const t = setTimeout(() => {
      setSelection([item], item.key);
      document.querySelector(`[data-key="${CSS.escape(item.key)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => clearTimeout(t);
  }, [data, select, setSelection]);

  const currentFolder = data?.path ?? path;
  const inWatchlist = watchlist.folders.has(currentFolder.toLowerCase());
  const isFavorite = favorites.some((f) => f.path.toLowerCase() === (data?.path ?? path).toLowerCase());

  const toggleFavorite = async () => {
    try {
      if (isFavorite) await api.removeFavorite(data?.path ?? path);
      else await api.addFavorite(data?.path ?? path);
      qc.invalidateQueries({ queryKey: ["favorites"] });
    } catch (e) {
      toastError(e);
    }
  };

  const copyPath = async (e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(currentFolder);
      } else {
        const ta = document.createElement("textarea");
        ta.value = currentFolder;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        ta.remove();
      }
      setCopiedPath(true);
      useUi.getState().toast("Copied folder path");
      window.setTimeout(() => setCopiedPath(false), 1500);
    } catch (err) {
      toastError(err);
    }
  };

  if (!path) return <EmptyState icon={<FolderOpen className="size-10" />} title="Pick a drive or folder in the sidebar" />;
  if (error) return <EmptyState icon={<FolderOpen className="size-10" />} title="Can't open this folder">{String(error)}</EmptyState>;

  const allItems: CardItem[] = sortVideos(data?.videos.map(fromFile) ?? [], sortKey, sortDir);
  const allFolders = sortFolders(data?.folders ?? [], sortKey, sortDir);
  const items = filter ? allItems.filter((i) => matchesFilter(i.name, filter)) : allItems;
  const folders = filter ? allFolders.filter((f) => matchesFilter(f.name, filter)) : allFolders;
  const subtitles = filter ? (data?.subtitles ?? []).filter((s) => matchesFilter(s.name, filter)) : (data?.subtitles ?? []);
  const shown = (n: number, total: number) => (filter ? `${n} of ${total}` : String(total));
  const openFirst = () => {
    if (folders[0]) navigate(browseUrl(folders[0].path));
    else if (items[0]) playItem(items[0]);
  };
  const indexing = data?.videos.some((v) => !v.video);

  const selectFolder = (e: React.MouseEvent, folder: FolderEntry) => {
    useUi.getState().clearSelection();
    const anchorIdx = folders.findIndex((f) => f.path === folderAnchor.current);
    if (e.shiftKey && anchorIdx >= 0) {
      const idx = folders.findIndex((f) => f.path === folder.path);
      const [from, to] = anchorIdx < idx ? [anchorIdx, idx] : [idx, anchorIdx];
      const range = folders.slice(from, to + 1).map((f) => f.path);
      setSelectedFolders((cur) => [...new Set([...(e.ctrlKey ? cur : []), ...range])]);
      return;
    }
    folderAnchor.current = folder.path;
    setSelectedFolders((cur) => (cur.includes(folder.path) ? cur.filter((p) => p !== folder.path) : [...cur, folder.path]));
  };

  const totalVideoSize = items.reduce((s, i) => s + (i.size || 0), 0);
  const totalVideoSecs = items.reduce((s, i) => s + (i.video?.durationS ?? 0), 0);
  const watchedCount = items.filter((i) => i.video?.isWatched).length;
  const videoSummary = [
    shown(items.length, allItems.length),
    totalVideoSize > 0 ? formatSize(totalVideoSize) : null,
    totalVideoSecs > 0 ? formatTotalDuration(totalVideoSecs) : null,
    watchedCount > 0 ? `${watchedCount} watched` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div onClick={clearFolders}>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding so content scrolls cleanly underneath. */}
      <div className="sticky top-0 z-20 -mx-6 mb-5 flex items-center justify-between gap-4 border-b border-zinc-800/70 bg-zinc-950/95 px-6 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            disabled={!data?.parent}
            onClick={() => data?.parent && navigate(browseUrl(data.parent))}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
            title="Up one level"
          >
            <ArrowUp className="size-4" />
          </button>
          <Breadcrumbs path={data?.path ?? path} />
          <button
            onClick={toggleFavorite}
            className={clsx(
              "shrink-0 rounded-md p-1 hover:bg-zinc-800",
              isFavorite ? "text-amber-400" : "text-subtle hover:text-zinc-300",
            )}
            title={isFavorite ? "Unpin from the sidebar" : "Pin to the sidebar"}
          >
            <Star className={clsx("size-4", isFavorite && "fill-current")} />
          </button>
          <button
            type="button"
            onClick={copyPath}
            className={clsx(
              "shrink-0 rounded-md p-1 hover:bg-zinc-800",
              copiedPath ? "text-emerald-400" : "text-subtle hover:text-zinc-300",
            )}
            title={`Copy folder path\n${currentFolder}`}
            aria-label="Copy folder path"
          >
            {copiedPath ? <Check className="size-4" /> : <Copy className="size-4" />}
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {indexing && (
            <span className="mr-2 flex items-center gap-1.5 text-xs text-subtle">
              <Loader2 className="size-3.5 animate-spin" /> Indexing…
            </span>
          )}
          <div className="mr-1">
            <QuickFilter value={filter} onChange={setFilter} onEnter={openFirst} />
          </div>
          <SortMenu scope="folder" />
          {viewMode === "grid" && <CardSizeSlider />}
          <ViewModeToggle />
          <button
            onClick={(e) => {
              e.stopPropagation();
              const r = e.currentTarget.getBoundingClientRect();
              setActionsMenu({ x: r.right - 224, y: r.bottom + 4 });
            }}
            className={clsx(
              "ml-1 rounded-md border border-zinc-800 p-1.5 hover:bg-zinc-800 hover:text-zinc-100",
              inWatchlist ? "text-violet-300" : "text-zinc-400",
            )}
            title="Folder actions: watchlist, scan, tag, open in Explorer"
          >
            <MoreHorizontal className="size-4" />
          </button>
        </div>
      </div>

      {isLoading && (
        <div aria-busy="true" aria-label="Loading folder">
          <section className="mb-7">
            <Skeleton className="mb-2 h-3.5 w-24" />
            <FolderGridSkeleton count={6} layout={viewMode} />
          </section>
          <section>
            <Skeleton className="mb-3 h-3.5 w-24" />
            <VideoGridSkeleton count={12} layout={viewMode} />
          </section>
        </div>
      )}

      {data && folders.length > 0 && (
        <section className="mb-7">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">
            Folders <span className="text-subtle">· {shown(folders.length, allFolders.length)}</span>
          </h2>
          <div
            className={clsx("grid gap-2", viewMode === "grid" ? "gap-x-4 gap-y-3" : "grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]")}
            // Folder tiles follow the card size slider, like the videos below them.
            style={viewMode === "grid" ? { gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))` } : undefined}
          >
            {folders.map((f) => (
              <FolderTile
                key={f.path}
                folder={f}
                layout={viewMode}
                preview={previewByPath.get(f.path.toLowerCase())}
                selected={selectedFolders.includes(f.path)}
                flash={flashFolder === f.path}
                selecting={selectedFolders.length > 0}
                onSelect={(e) => selectFolder(e, f)}
                onOpen={() => navigate(browseUrl(f.path))}
                onContextMenu={(e) => setFolderMenu({ x: e.clientX, y: e.clientY, path: f.path })}
              />
            ))}
          </div>
        </section>
      )}

      {data && items.length > 0 && (
        <section className="mb-7">
          <div className="mb-3 flex flex-wrap items-baseline gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-subtle">Videos</h2>
            <span className="text-xs tabular-nums text-subtle">· {videoSummary}</span>
          </div>
          <VideoGrid items={items} />
        </section>
      )}

      {data && subtitles.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">
            Subtitles <span className="text-subtle">· {shown(subtitles.length, data.subtitles.length)}</span>
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
            {subtitles.map((s) => (
              <div
                key={s.path}
                onMouseDown={dragOutHandler([s.path], s.name)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSubMenu({ x: e.clientX, y: e.clientY, path: s.path });
                }}
                className="flex cursor-grab items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2.5 text-sm text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800/60 active:cursor-grabbing"
                title={`${s.path}\nDrag to a player to load it`}
              >
                <Captions className="size-5 shrink-0 text-sky-400/80" />
                <span className="truncate">{s.name}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {data && !data.folders.length && !data.videos.length && !data.subtitles.length && (
        <EmptyState icon={<FolderOpen className="size-10" />} title="No videos or folders here" />
      )}
      {data && filter && !folders.length && !items.length && !subtitles.length && (data.folders.length > 0 || data.videos.length > 0) && (
        <EmptyState icon={<FolderOpen className="size-10" />} title={`Nothing here matches "${filter}"`}>
          Only this folder is filtered, not its subfolders. Press Esc to clear, or use the search bar to look through the whole library.
        </EmptyState>
      )}

      {actionsMenu && (
        <ContextMenu
          x={actionsMenu.x}
          y={actionsMenu.y}
          onClose={() => setActionsMenu(null)}
          items={[
            {
              label: isFavorite ? "Unpin from the sidebar" : "Pin to the sidebar",
              icon: <Star className="size-3.5" />,
              onClick: toggleFavorite,
            },
            inWatchlist
              ? {
                  label: "Remove from watchlist",
                  icon: <ListChecks className="size-3.5" />,
                  onClick: () => removeFromWatchlist({ folders: [currentFolder] }),
                }
              : {
                  label: "Add to watchlist",
                  icon: <ListPlus className="size-3.5" />,
                  onClick: () => addToWatchlist({ folders: [currentFolder] }),
                },
            ...(() => {
              const sub = buildPlaylistSubmenu({
                playlists,
                excludeId: DEFAULT_PLAYLIST_ID,
                isIn: (pid) => memberships.hasFolder(pid, currentFolder),
                onAdd: (pl) => addToWatchlist({ folders: [currentFolder], playlistId: pl.id, playlistName: pl.name }),
                onRemove: (pl) => removeFromWatchlist({ folders: [currentFolder], playlistId: pl.id, playlistName: pl.name }),
              });
              return sub ? [sub] : [];
            })(),
            { separator: true, label: "" },
            {
              label: "Scan subfolders",
              icon: <ScanSearch className="size-3.5" />,
              disabled: !data?.folders.length,
              onClick: () =>
                api.scanFolder(currentFolder).then(() => useUi.getState().toast("Scanning subfolders in the background…"), toastError),
            },
            {
              label: "Tag every video…",
              icon: <Tags className="size-3.5" />,
              disabled: !allItems.length && !data?.folders.length,
              onClick: () => setTagDialog({ folders: [currentFolder], recursive: false }),
            },
            {
              label: "Tag every video with people…",
              icon: <Users className="size-3.5" />,
              disabled: !allItems.length && !data?.folders.length,
              onClick: () => setPeopleDialog({ folders: [currentFolder], recursive: false }),
            },
            { separator: true, label: "" },
            {
              label: "Open in Explorer",
              icon: <FolderOpen className="size-3.5" />,
              onClick: () => api.openInExplorer(currentFolder).catch(toastError),
            },
          ]}
        />
      )}

      {selectedFolders.length > 0 && (
        <FolderBulkBar
          count={selectedFolders.length}
          total={folders.length}
          hasPlaylists={playlists.length > 1}
          onSelectAll={() => setSelectedFolders(folders.map((f) => f.path))}
          onTag={() => setTagDialog({ folders: selectedFolders, recursive: true })}
          onPeople={() => setPeopleDialog({ folders: selectedFolders, recursive: true })}
          onWatchlist={(e) => {
            if (playlists.length > 1) setPlaylistPicker({ x: e.clientX - 110, y: e.clientY - 260, folders: selectedFolders });
            else addToWatchlist({ folders: selectedFolders });
          }}
          onDelete={() => setDeletingFolders(selectedFolders)}
          onClear={clearFolders}
        />
      )}
      {folderMenu &&
        (() => {
          // Right-clicking one of several selected folders acts on the whole selection.
          const targets =
            selectedFolders.length > 1 && selectedFolders.includes(folderMenu.path) ? selectedFolders : [folderMenu.path];
          const multi = targets.length > 1;
          const listed = !multi && watchlist.folders.has(folderMenu.path.toLowerCase());
          return (
            <ContextMenu
              x={folderMenu.x}
              y={folderMenu.y}
              onClose={() => setFolderMenu(null)}
              items={[
                { label: "Open", icon: <FolderOpen className="size-3.5" />, disabled: multi, onClick: () => navigate(browseUrl(folderMenu.path)) },
                {
                  label: "Open in new tab",
                  icon: <ExternalLink className="size-3.5" />,
                  disabled: multi,
                  onClick: () => useTabs.getState().openTab(browseUrl(folderMenu.path), { afterActive: true }),
                },
                listed
                  ? {
                      label: "Remove from watchlist",
                      icon: <ListX className="size-3.5" />,
                      onClick: () => removeFromWatchlist({ folders: targets }),
                    }
                  : {
                      label: multi ? `Add ${targets.length} folders to watchlist` : "Add to watchlist",
                      icon: <ListPlus className="size-3.5" />,
                      onClick: () => addToWatchlist({ folders: targets }),
                    },
                ...(() => {
                  const sub = buildPlaylistSubmenu({
                    playlists,
                    excludeId: DEFAULT_PLAYLIST_ID,
                    multi,
                    label: multi ? `Add ${targets.length} folders to playlist` : "Add to playlist",
                    isIn: (pid) => memberships.hasFolder(pid, folderMenu.path),
                    onAdd: (pl) => addToWatchlist({ folders: targets, playlistId: pl.id, playlistName: pl.name }),
                    onRemove: !multi
                      ? (pl) => removeFromWatchlist({ folders: targets, playlistId: pl.id, playlistName: pl.name })
                      : undefined,
                  });
                  return sub ? [sub] : [];
                })(),
                {
                  label: multi ? `Tag videos in ${targets.length} folders…` : "Tag videos…",
                  icon: <Tags className="size-3.5" />,
                  onClick: () => setTagDialog({ folders: targets, recursive: true }),
                },
                {
                  label: multi ? `Tag people in ${targets.length} folders…` : "Tag with people…",
                  icon: <Users className="size-3.5" />,
                  onClick: () => setPeopleDialog({ folders: targets, recursive: true }),
                },
                {
                  label: "Show in Explorer",
                  icon: <Folder className="size-3.5" />,
                  disabled: multi,
                  onClick: () => api.revealInExplorer(folderMenu.path).catch(toastError),
                },
                { separator: true, label: "" },
                {
                  label: multi ? `Delete ${targets.length} folders…` : "Delete…",
                  icon: <Trash2 className="size-3.5" />,
                  danger: true,
                  onClick: () => setDeletingFolders(targets),
                },
              ]}
            />
          );
        })()}
      {deletingFolders && (
        <DeleteFoldersDialog paths={deletingFolders} onDone={clearFolders} onClose={() => setDeletingFolders(null)} />
      )}
      {subMenu && (
        <ContextMenu
          x={subMenu.x}
          y={subMenu.y}
          onClose={() => setSubMenu(null)}
          items={[
            { label: "Rename…", icon: <Pencil className="size-3.5" />, onClick: () => setRenamingSub(subMenu.path) },
            {
              label: "Show in Explorer",
              icon: <FolderOpen className="size-3.5" />,
              onClick: () => api.revealInExplorer(subMenu.path).catch(toastError),
            },
            { separator: true, label: "" },
            { label: "Delete…", icon: <Trash2 className="size-3.5" />, danger: true, onClick: () => setDeletingSub(subMenu.path) },
          ]}
        />
      )}
      {deletingSub && <DeleteDialog paths={[deletingSub]} hasVideos={false} onClose={() => setDeletingSub(null)} />}
      {renamingSub && <RenameDialog path={renamingSub} isVideo={false} onClose={() => setRenamingSub(null)} />}
      {tagDialog && (
        <TagFoldersDialog
          folders={tagDialog.folders}
          defaultRecursive={tagDialog.recursive}
          onDone={clearFolders}
          onClose={() => setTagDialog(null)}
        />
      )}
      {peopleDialog && (
        <TagPeopleFoldersDialog
          folders={peopleDialog.folders}
          defaultRecursive={peopleDialog.recursive}
          onDone={clearFolders}
          onClose={() => setPeopleDialog(null)}
        />
      )}
      {playlistPicker && (
        <PlaylistPicker
          folders={playlistPicker.folders}
          x={playlistPicker.x}
          y={playlistPicker.y}
          onClose={() => setPlaylistPicker(null)}
        />
      )}
    </div>
  );
}
