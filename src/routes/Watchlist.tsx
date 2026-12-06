import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowDownToLine, ArrowUpToLine, Check, CheckCircle2, ExternalLink, Film, FolderOpen, FolderSearch, GripVertical, ListChecks, Play, RotateCcw, Trash2, Users, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import type { FolderPreview, WatchItem } from "../api/types";
import { browseUrl, parentFolder } from "../components/Sidebar";
import { Button, ConfirmDialog, ContextMenu, EmptyState, type MenuItem } from "../components/ui";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { Skeleton, VideoGridSkeleton } from "../components/Skeleton";
import { playItem, useCardWidth } from "../components/VideoGrid";
import { ViewModeToggle } from "../components/ViewModeToggle";
import { FolderGraphic, folderMeta } from "../components/FolderPreview";
import { TagPeopleFoldersDialog } from "../components/PersonPicker";
import { FrameScrubBars, FrameScrubImages, useFrameScrub } from "../components/FrameScrub";
import { folderName, formatDuration, fromLibrary, progressOf, thumbSrc } from "../lib/format";
import { useRemoveFromWatchlist, useWatchlist } from "../lib/watchlist";
import { toastError, useUi } from "../store";
import { handleCtrlNewTab, useTabs } from "../tabs";

type View = "grid" | "list";

function readView(): View {
  try {
    return localStorage.getItem("watchlistView") === "grid" ? "grid" : "list";
  } catch {
    return "list";
  }
}

function Thumbnail({ item, className, zoom }: { item: WatchItem; className?: string; zoom?: boolean }) {
  const [failed, setFailed] = useState(false);
  const v = item.video;
  const src = thumbSrc(v);
  const progress = progressOf(v);
  const scrub = useFrameScrub(v);
  return (
    <div
      {...scrub.handlers}
      className={clsx(
        "relative aspect-video shrink-0 overflow-hidden bg-gradient-to-br from-zinc-800/90 to-zinc-900 ring-1 ring-inset ring-white/[0.06]",
        className,
      )}
    >
      {src && !failed ? (
        <img
          src={src}
          onError={() => setFailed(true)}
          className={clsx(
            "size-full object-cover",
            zoom && !scrub.scrubbing && "transition-transform duration-300 ease-out group-hover:scale-[1.035]",
          )}
          draggable={false}
          loading="lazy"
          decoding="async"
        />
      ) : (
        <div className="flex size-full items-center justify-center text-subtle">
          <Film className="size-7 opacity-75" strokeWidth={1.5} />
        </div>
      )}
      <FrameScrubImages scrub={scrub} />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
      {zoom && v?.online && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            playItem(fromLibrary(v));
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          title={progress && progress < 0.9 ? "Resume" : "Play"}
          aria-label={`Play ${v.filename}`}
          className="absolute inset-0 m-auto flex size-10 scale-90 cursor-pointer items-center justify-center rounded-full bg-violet-600/95 text-white opacity-0 shadow-lg shadow-black/50 ring-1 ring-white/25 transition-[transform,opacity,background-color] duration-200 group-hover:scale-100 group-hover:opacity-100 hover:!scale-110 hover:bg-violet-500"
        >
          <Play className="ml-0.5 size-4 fill-current" />
        </button>
      )}
      {v?.durationS != null && (
        <span
          className={clsx(
            "absolute right-1.5 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-zinc-50 ring-1 ring-white/10",
            scrub.scrubbing ? "bottom-3" : "bottom-1.5",
          )}
        >
          {scrub.frame ? `${formatDuration(scrub.frame.atS)} / ${formatDuration(v.durationS)}` : formatDuration(v.durationS)}
        </span>
      )}
      <FrameScrubBars scrub={scrub} />
      {progress != null && progress > 0.01 && !scrub.scrubbing && !scrub.loading && (
        <div className="absolute inset-x-0 bottom-0 h-1 bg-black/60">
          <div
            className="h-full bg-gradient-to-r from-violet-600 to-violet-400 shadow-[0_0_8px_var(--color-violet-500)]"
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      )}
    </div>
  );
}

/** A containing folder exists to open: not a drive root, and the item's drive is reachable. */
function containingAvailable(item: WatchItem): boolean {
  if (item.folder) return parentFolder(item.folder.path) !== item.folder.path && item.folder.exists;
  return !!item.video?.path && item.video.online;
}

function details(item: WatchItem, preview?: FolderPreview): { title: string; meta: string; missing: boolean } {
  if (item.folder) {
    const f = item.folder;
    if (!f.exists) return { title: f.name, meta: `${f.path} — folder not found`, missing: true };
    const counts = folderMeta(preview);
    return { title: f.name, meta: counts ? `${parentFolder(f.path)} · ${counts}` : parentFolder(f.path), missing: false };
  }
  const v = item.video!;
  const parts: string[] = [];
  if (v.isWatched) parts.push("Watched");
  else if (v.lastPositionS && v.lastPositionS > 10) parts.push(`Resume at ${formatDuration(v.lastPositionS)}`);
  if (v.path) parts.push(folderName(parentFolder(v.path)));
  if (v.path) parts.push(v.path.slice(0, 2).toUpperCase());
  if (!v.online) parts.push("offline");
  return { title: v.filename, meta: parts.join(" · "), missing: !v.online };
}

export function WatchlistPage() {
  // Set with the size slider in grid view; remembered for this page.
  const cardWidth = useCardWidth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: items = [], isLoading } = useWatchlist();
  const folderPaths = items.flatMap((i) => (i.folder?.exists ? [i.folder.path] : []));
  const { data: previews = [] } = useQuery({
    queryKey: ["folder-previews", "watchlist", folderPaths.join("|")],
    queryFn: () => api.folderPreviews(folderPaths),
    enabled: folderPaths.length > 0,
  });
  const previewByPath = useMemo(() => new Map(previews.map((p) => [p.path.toLowerCase(), p])), [previews]);
  const previewOf = (item: WatchItem) => (item.folder ? previewByPath.get(item.folder.path.toLowerCase()) : undefined);
  const remove = useRemoveFromWatchlist();
  const [confirmClear, setConfirmClear] = useState(false);
  // Drag-to-reorder: the dragged item and the gap it would drop into.
  const [dragId, setDragId] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; item: WatchItem } | null>(null);
  const [peopleFolder, setPeopleFolder] = useState<string | null>(null);
  const [view, setViewState] = useState<View>(readView);
  const setView = (v: View) => {
    setViewState(v);
    try {
      localStorage.setItem("watchlistView", v);
    } catch {
      /* storage unavailable */
    }
  };

  const selection = useUi((s) => s.selection);
  const setSelection = useUi((s) => s.setSelection);
  const clearSelection = useUi((s) => s.clearSelection);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && (e.target as HTMLElement).tagName !== "INPUT") clearSelection();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [clearSelection]);

  const done = items.filter((i) => i.done).length;
  const refresh = () => qc.invalidateQueries({ queryKey: ["watchlist"] });

  /** The folder that holds this item, with the item highlighted once it opens. */
  const openContaining = (item: WatchItem) => {
    const path = item.folder?.path ?? item.video?.path;
    if (path) navigate(browseUrl(parentFolder(path), path));
  };

  const open = (item: WatchItem) => {
    if (item.folder) navigate(browseUrl(item.folder.path));
    else if (item.video) playItem(fromLibrary(item.video));
  };

  const toggleDone = async (item: WatchItem) => {
    qc.setQueryData<WatchItem[]>(["watchlist"], (old) => old?.map((i) => (i.id === item.id ? { ...i, done: !i.done } : i)));
    await api.setWatchlistDone(item.id, !item.done).catch(toastError);
    refresh();
  };

  /** Show a new order immediately; the backend follows. */
  const saveOrder = async (next: WatchItem[]) => {
    qc.setQueryData(["watchlist"], next);
    await api.reorderWatchlist(next.map((i) => i.id)).catch(toastError);
    refresh();
  };

  const moveTo = (item: WatchItem, where: "top" | "bottom") => {
    const rest = items.filter((i) => i.id !== item.id);
    saveOrder(where === "top" ? [item, ...rest] : [...rest, item]);
  };

  const drop = () => {
    if (dragId == null || dropIndex == null) return;
    const from = items.findIndex((i) => i.id === dragId);
    const next = items.filter((i) => i.id !== dragId);
    next.splice(dropIndex > from ? dropIndex - 1 : dropIndex, 0, items[from]);
    setDragId(null);
    setDropIndex(null);
    saveOrder(next);
  };

  const itemProps = (item: WatchItem, index: number, selected: boolean) => ({
    draggable: true,
    "data-nav": item.video ? "video" : "item",
    "data-selected": selected,
    tabIndex: -1,
    onDragStart: (e: React.DragEvent) => {
      setDragId(item.id);
      e.dataTransfer.effectAllowed = "move";
    },
    onDragEnd: () => {
      setDragId(null);
      setDropIndex(null);
    },
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const before = view === "grid" ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
      setDropIndex(before ? index : index + 1);
    },
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button === 1 && item.folder?.exists) e.preventDefault();
    },
    onAuxClick: (e: React.MouseEvent) => {
      if (e.button !== 1 || !item.folder?.exists) return;
      e.preventDefault();
      e.stopPropagation();
      useTabs.getState().openTab(browseUrl(item.folder.path), { background: true, afterActive: true });
    },
    onClick: (e: React.MouseEvent) => {
      if (item.folder) {
        if (item.folder.exists && handleCtrlNewTab(e, browseUrl(item.folder.path))) return;
        clearSelection();
        open(item);
        return;
      }
      if (item.video) {
        e.stopPropagation();
        const card = fromLibrary(item.video);
        setSelection([card], card.key);
      }
    },
    onDoubleClick: () => {
      if (item.video) playItem(fromLibrary(item.video));
    },
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      setMenu({ x: e.clientX, y: e.clientY, item });
    },
  });

  /** Where the dragged item would land, drawn before this item or (for the last one) after it. */
  const marker = (index: number) => {
    if (dragId == null) return null;
    const line = view === "grid" ? "absolute inset-y-0 w-0.5 rounded bg-violet-500" : "absolute inset-x-0 h-0.5 rounded bg-violet-500";
    return (
      <>
        {dropIndex === index && <div className={clsx(line, view === "grid" ? "-left-2" : "-top-1")} />}
        {dropIndex === items.length && index === items.length - 1 && (
          <div className={clsx(line, view === "grid" ? "-right-2" : "-bottom-1")} />
        )}
      </>
    );
  };

  const doneCheckbox = (item: WatchItem, className?: string) => (
    <button
      onClick={(e) => {
        e.stopPropagation();
        toggleDone(item);
      }}
      onDoubleClick={(e) => e.stopPropagation()}
      title={item.done ? "Mark as not done" : "Mark as done"}
      className={clsx(
        "flex size-5 shrink-0 items-center justify-center rounded-full border",
        item.done ? "border-emerald-500 bg-emerald-500 text-white" : "border-zinc-500 hover:border-zinc-300",
        className,
      )}
    >
      {item.done && <Check className="size-3.5" />}
    </button>
  );

  const menuItems = (item: WatchItem): MenuItem[] => {
    const index = items.findIndex((i) => i.id === item.id);
    return [
      { label: "Move to top", icon: <ArrowUpToLine className="size-3.5" />, disabled: index === 0, onClick: () => moveTo(item, "top") },
      {
        label: "Move to bottom",
        icon: <ArrowDownToLine className="size-3.5" />,
        disabled: index === items.length - 1,
        onClick: () => moveTo(item, "bottom"),
      },
      { separator: true, label: "" },
      item.folder
        ? { label: "Open folder", icon: <FolderOpen className="size-3.5" />, disabled: !item.folder.exists, onClick: () => open(item) }
        : { label: "Play", icon: <Play className="size-3.5" />, disabled: !item.video?.online, onClick: () => open(item) },
      ...(item.folder
        ? [
            {
              label: "Open in new tab",
              icon: <ExternalLink className="size-3.5" />,
              disabled: !item.folder.exists,
              onClick: () => useTabs.getState().openTab(browseUrl(item.folder!.path), { afterActive: true }),
            },
          ]
        : []),
      {
        label: "Open containing folder",
        icon: <FolderSearch className="size-3.5" />,
        disabled: !containingAvailable(item),
        onClick: () => openContaining(item),
      },
      {
        label: "Open containing folder in new tab",
        icon: <ExternalLink className="size-3.5" />,
        disabled: !containingAvailable(item),
        onClick: () => {
          const path = item.folder?.path ?? item.video?.path;
          if (path) useTabs.getState().openTab(browseUrl(parentFolder(path), path), { afterActive: true });
        },
      },
      ...(item.folder
        ? [
            {
              label: "Tag with people…",
              icon: <Users className="size-3.5" />,
              disabled: !item.folder.exists,
              onClick: () => setPeopleFolder(item.folder!.path),
            },
          ]
        : []),
      {
        label: item.done ? "Mark as not done" : "Mark as done",
        icon: <Check className="size-3.5" />,
        onClick: () => toggleDone(item),
      },
      { separator: true, label: "" },
      { label: "Remove from watchlist", icon: <X className="size-3.5" />, danger: true, onClick: () => remove({ ids: [item.id] }) },
    ];
  };

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding like the folder view. */}
      <div className="sticky top-0 z-20 -mx-6 mb-5 flex items-center justify-between gap-4 border-b border-zinc-800/70 bg-zinc-950/95 px-6 py-2.5">
        <div className="min-w-0">
          <h1 className="truncate text-lg font-semibold leading-tight text-zinc-50">Watchlist</h1>
          <div className="truncate text-[13px] text-zinc-400">
            {items.length ? `${items.length - done} to watch${done ? ` · ${done} done` : ""}` : "Empty"}
          </div>
        </div>
        {items.length > 0 && (
          <div className="flex shrink-0 items-center gap-1">
            {done > 0 && (
              <>
                <Button
                  variant="ghost"
                  title="Untick every item so the whole list is to watch again (videos keep their watched mark)"
                  onClick={() =>
                    Promise.all(items.filter((i) => i.done).map((i) => api.setWatchlistDone(i.id, false))).then(refresh, toastError)
                  }
                >
                  <RotateCcw className="size-4" /> Mark all unwatched
                </Button>
                <Button variant="ghost" onClick={() => api.clearWatchlist(true).then(refresh, toastError)}>
                  <CheckCircle2 className="size-4" /> Clear completed
                </Button>
              </>
            )}
            <Button variant="ghost" onClick={() => setConfirmClear(true)}>
              <Trash2 className="size-4" /> Clear all
            </Button>
            {view === "grid" && <CardSizeSlider />}
            <ViewModeToggle value={view} onChange={setView} />
          </div>
        )}
      </div>

      {isLoading &&
        (view === "grid" ? (
          <VideoGridSkeleton count={8} layout="grid" />
        ) : (
          <div aria-busy="true" aria-label="Loading watchlist" className="max-w-4xl space-y-1.5">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="flex items-center gap-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-2.5">
                <Skeleton className="size-4 shrink-0 rounded" />
                <Skeleton className="size-5 shrink-0 rounded-md" />
                <Skeleton className="h-16 w-28 shrink-0 rounded-lg" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-3/5" />
                  <Skeleton className="h-3 w-2/5" />
                </div>
              </div>
            ))}
          </div>
        ))}

      {!isLoading && !items.length && (
        <EmptyState icon={<ListChecks className="size-10" />} title="Your watchlist is empty">
          Right-click a video or folder and choose <span className="text-zinc-300">Add to watchlist</span>, or use the watchlist button
          in a folder's toolbar.
        </EmptyState>
      )}

      {/* No scroll anchoring: when the item under the cursor moves (e.g. "Move to top"), the browser
          would otherwise scroll along with it. */}
      <ul
        className={clsx("[overflow-anchor:none]", view === "grid" ? "grid gap-x-4 gap-y-5" : "max-w-4xl space-y-1.5")}
        style={view === "grid" ? { gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))` } : undefined}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          drop();
        }}
      >
        {items.map((item, index) => {
          const { title, meta, missing } = details(item, previewOf(item));
          const selected = !!item.video && selection.has(`v${item.video.id}`);
          return view === "grid" ? (
            <li
              key={item.id}
              {...itemProps(item, index, selected)}
              className={clsx("cv-watchlist-card group relative cursor-pointer outline-none", dragId === item.id && "opacity-40")}
            >
              {marker(index)}
              <div className="relative">
                {item.folder ? (
                  <FolderGraphic preview={previewOf(item)} className={clsx((item.done || missing) && "opacity-50")} />
                ) : (
                  <Thumbnail
                    item={item}
                    zoom
                    className={clsx(
                      "w-full rounded-xl shadow-md shadow-black/30 outline outline-2 outline-offset-2 transition-[outline-color,box-shadow] duration-200",
                      selected
                        ? "outline-violet-500 shadow-lg shadow-violet-950/40"
                        : "outline-transparent group-hover:outline-violet-500/60 group-hover:shadow-lg group-hover:shadow-black/50",
                      (item.done || missing) && "opacity-50",
                    )}
                  />
                )}
                {doneCheckbox(item, clsx("absolute left-2 bg-black/80 ring-1 ring-white/15", item.folder ? "top-5" : "top-2"))}
                <div
                  className={clsx(
                    "absolute right-2 flex gap-1 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100",
                    item.folder ? "top-5" : "top-2",
                  )}
                >
                  <button
                    disabled={!containingAvailable(item)}
                    onClick={(e) => {
                      e.stopPropagation();
                      openContaining(item);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className="rounded-md bg-black/80 p-1 text-zinc-200 ring-1 ring-white/10 transition-colors hover:bg-black/95 hover:text-white disabled:pointer-events-none disabled:opacity-40"
                    title="Open containing folder"
                  >
                    <FolderSearch className="size-4" />
                  </button>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      remove({ ids: [item.id] });
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    className="rounded-md bg-black/80 p-1 text-zinc-200 ring-1 ring-white/10 transition-colors hover:bg-black/95 hover:text-red-300"
                    title="Remove from watchlist"
                  >
                    <X className="size-4" />
                  </button>
                </div>
              </div>
              <div className={clsx("mt-2 px-0.5", (item.done || missing) && "opacity-50")}>
                <div
                  className={clsx(
                    "line-clamp-2 text-sm font-medium leading-snug transition-colors",
                    selected ? "text-violet-200" : "text-zinc-200 group-hover:text-zinc-50",
                    item.done && "line-through",
                  )}
                  title={title}
                >
                  {title}
                </div>
                <div className="mt-1 truncate text-xs text-subtle" title={meta}>
                  {meta}
                </div>
              </div>
            </li>
          ) : (
            <li
              key={item.id}
              {...itemProps(item, index, selected)}
              className={clsx(
                "cv-watchlist-row surface-card group relative flex cursor-pointer items-center gap-3 rounded-xl border p-2 pr-3 outline-none transition-colors duration-150",
                selected
                  ? "border-violet-500/60 bg-violet-600/15"
                  : "border-zinc-800/80 bg-zinc-900/50 hover:border-zinc-700/90 hover:bg-zinc-900/90",
                dragId === item.id && "opacity-40",
              )}
            >
              {selected && <span className="absolute inset-y-2 left-0 w-[3px] rounded-r-full bg-violet-400" />}
              {marker(index)}
              <GripVertical className="size-4 shrink-0 cursor-grab text-subtle group-hover:text-zinc-400" />
              {doneCheckbox(item)}
              <div className={clsx("flex min-w-0 flex-1 items-center gap-3", (item.done || missing) && "opacity-50")}>
                {item.folder ? (
                  <FolderGraphic preview={previewOf(item)} compact className="w-36 shrink-0" />
                ) : (
                  <Thumbnail item={item} className="w-36 rounded-md" />
                )}
                <div className="min-w-0">
                  <div className={clsx("truncate text-sm font-medium text-zinc-100", item.done && "line-through")} title={title}>
                    {title}
                  </div>
                  <div className="mt-1 truncate text-xs text-subtle" title={meta}>
                    {meta}
                  </div>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1 opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    open(item);
                  }}
                  className="cursor-pointer rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  title={item.folder ? "Open folder" : "Play"}
                >
                  {item.folder ? <FolderOpen className="size-4" /> : <Play className="size-4" />}
                </button>
                <button
                  disabled={!containingAvailable(item)}
                  onClick={(e) => {
                    e.stopPropagation();
                    openContaining(item);
                  }}
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-30"
                  title="Open containing folder"
                >
                  <FolderSearch className="size-4" />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    remove({ ids: [item.id] });
                  }}
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-red-300"
                  title="Remove from watchlist"
                >
                  <X className="size-4" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.item)} onClose={() => setMenu(null)} />}
      {peopleFolder && (
        <TagPeopleFoldersDialog folders={[peopleFolder]} defaultRecursive onClose={() => setPeopleFolder(null)} />
      )}
      {confirmClear && (
        <ConfirmDialog
          title="Clear the watchlist?"
          message="Removes every item from the list. The videos and folders themselves aren't touched."
          confirmLabel="Clear all"
          danger
          onConfirm={() => api.clearWatchlist(false).then(refresh, toastError)}
          onClose={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
