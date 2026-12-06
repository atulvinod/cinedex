import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  Check,
  CheckCircle2,
  Circle,
  CircleCheck,
  Captions,
  ExternalLink,
  FileX2,
  Film,
  Folder,
  FolderOpen,
  HardDrive,
  ListPlus,
  ListX,
  Pencil,
  Play,
  RotateCcw,
  Tags,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api, resolveVideoIds } from "../api";
import type { CardItem, Tag } from "../api/types";
import { dragOutHandler } from "../lib/drag";
import { pickAndLinkSubtitle } from "../lib/subtitles";
import {
  DEFAULT_PLAYLIST_ID,
  useAddToWatchlist,
  usePlaylistMemberships,
  usePlaylists,
  useRemoveFromWatchlist,
  useWatchlistMembership,
} from "../lib/watchlist";
import { folderName, formatDuration, formatSize, progressOf, resolutionLabel, thumbSrc } from "../lib/format";
import { toastError, useUi } from "../store";
import { handleCtrlNewTab, middleClickTab, useTabs } from "../tabs";
import { useLocation, useNavigate } from "react-router-dom";
import { browseUrl, parentFolder } from "./Sidebar";
import { DeleteDialog } from "./DeleteDialog";
import { FrameScrubBars, FrameScrubImages, useFrameScrub } from "./FrameScrub";
import { PersonPicker } from "./PersonPicker";
import { PlaylistPicker, buildPlaylistSubmenu } from "./PlaylistPicker";
import { RenameDialog } from "./RenameDialog";
import { ScrollRow } from "./ScrollRow";
import { TagChip, TagPicker } from "./TagPicker";
import { VirtualRows } from "./VirtualRows";
import { Button, ConfirmDialog, ContextMenu, type MenuItem } from "./ui";

export async function playItem(item: CardItem, opts: { subtitle?: string; fromStart?: boolean; startS?: number } = {}) {
  try {
    // Send the exact path when we have one (it may be a duplicate copy), plus the id if known.
    await api.play({ path: item.path ?? undefined, videoId: item.videoId ?? undefined, ...opts });
  } catch (e) {
    toastError(e);
  }
}

export function useMarkWatched() {
  const qc = useQueryClient();
  return async (items: CardItem[], watched: boolean) => {
    try {
      await api.setWatched(await resolveVideoIds(items), watched);
      qc.invalidateQueries();
    } catch (e) {
      toastError(e);
    }
  };
}

interface Props {
  items: CardItem[];
  /** Extra context-menu entries for a specific view (e.g. "Remove from history"). */
  extraMenu?: (item: CardItem) => MenuItem[];
  layout?: "grid" | "list" | "row";
  /** Show where each video lives, drive and folder (for views that mix folders, like a label's page). */
  showLocation?: boolean;
  /** Don't show this label's chip on the cards (e.g. on that label's own page). */
  hideTagId?: number;
  /** Custom item renderer for `layout="row"` when non-video cards (like folders) are interleaved in order. */
  renderRowItems?: (renderVideo: (item: CardItem, index: number) => ReactNode) => ReactNode;
}

// The same video can be in several grids (e.g. on Home); only one should act on a key press.
let keyHandledAt = -1;

// Videos already asked for thumbnails this session, so re-renders don't resend them.
const mediaRequested = new Set<number>();

/**
 * Library views (labels, search, home) can show videos whose folder was never opened, so they
 * may lack a thumbnail or duration. Ask the backend to generate them; folder views do this
 * themselves when listing.
 */
function useEnsureMedia(items: CardItem[]) {
  useEffect(() => {
    const missing = items
      .filter((i) => i.source === "library" && i.video?.online && (!i.video.thumb || i.video.durationS == null))
      .map((i) => i.video!.id)
      .filter((id) => !mediaRequested.has(id));
    if (!missing.length) return;
    missing.forEach((id) => mediaRequested.add(id));
    api.ensureMedia(missing).catch(() => missing.forEach((id) => mediaRequested.delete(id)));
  }, [items]);
}

/** Minimum card width, from the size slider (the same on every page). */
export function useCardWidth() {
  return useUi((s) => s.cardSize);
}

const VIRTUALIZE_FROM = 60;
const LIST_ROW_HEIGHT = 58;
// Same sizing as the plain grid: cards at least the page's card size wide, 1rem apart, rows 1.25rem apart.
const CARD_GAP_X = 16;
const CARD_GAP_Y = 20;
/** Below the 16:9 thumbnail: 8px gap plus the card's fixed 38px text area. */
const CARD_TEXT_HEIGHT = 46;

function VirtualCardGrid({
  items,
  minWidth,
  renderCard,
}: {
  items: CardItem[];
  minWidth: number;
  renderCard: (item: CardItem, i: number) => ReactNode;
}) {
  const [width, setWidth] = useState(0);
  const cols = Math.max(1, Math.floor((width + CARD_GAP_X) / (minWidth + CARD_GAP_X)));
  const cardWidth = width ? (width - CARD_GAP_X * (cols - 1)) / cols : minWidth;
  const rows = Math.ceil(items.length / cols);
  return (
    <VirtualRows
      count={rows}
      // Exact, not a guess: cards have a fixed height, so rows never shift as they're measured.
      estimateSize={(cardWidth * 9) / 16 + CARD_TEXT_HEIGHT}
      gap={CARD_GAP_Y}
      onWidth={setWidth}
      renderRow={(r) => (
        <div className="grid gap-x-4" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
          {items.slice(r * cols, r * cols + cols).map((item, j) => renderCard(item, r * cols + j))}
        </div>
      )}
    />
  );
}

export function VideoGrid({ items, extraMenu, layout, showLocation, hideTagId, renderRowItems }: Props) {
  const viewMode = useUi((s) => s.viewMode);
  const selection = useUi((s) => s.selection);
  const anchorKey = useUi((s) => s.anchorKey);
  const setSelection = useUi((s) => s.setSelection);
  const clearSelection = useUi((s) => s.clearSelection);
  const mode = layout ?? viewMode;
  const cardWidth = useCardWidth();
  useEnsureMedia(items);
  const [menu, setMenu] = useState<{ x: number; y: number; item: CardItem } | null>(null);
  const [picker, setPicker] = useState<{ x: number; y: number; items: CardItem[] } | null>(null);
  const [peoplePicker, setPeoplePicker] = useState<{ x: number; y: number; items: CardItem[] } | null>(null);
  const [renaming, setRenaming] = useState<CardItem | null>(null);
  const [deleting, setDeleting] = useState<string[] | null>(null);
  const [forgetting, setForgetting] = useState<CardItem[] | null>(null);
  const canModify = (item: CardItem) => !!item.path && item.video?.online !== false;
  const canForget = (item: CardItem) => item.video?.online === false && item.videoId != null;
  const markWatched = useMarkWatched();
  const qc = useQueryClient();
  const addToWatchlist = useAddToWatchlist();
  const removeFromWatchlist = useRemoveFromWatchlist();
  const watchlist = useWatchlistMembership();
  const { data: playlists = [] } = usePlaylists();
  const memberships = usePlaylistMemberships();
  const navigate = useNavigate();
  const location = useLocation();
  const currentFolder =
    location.pathname === "/browse" ? new URLSearchParams(location.search).get("path")?.toLowerCase() : undefined;

  // Ctrl+A / Escape / F2 for the grid that's on screen.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).tagName === "INPUT") return;
      if (e.key === "Escape") clearSelection();
      if (e.key === "Delete" && selection.size > 0 && keyHandledAt !== e.timeStamp) {
        // The whole selection, which on Home can span several grids.
        const targets = [...selection.values()].filter(canModify);
        if (targets.length) {
          keyHandledAt = e.timeStamp;
          setDeleting(targets.map((i) => i.path!));
        }
      }
      if (e.key === "F2" && selection.size === 1 && keyHandledAt !== e.timeStamp) {
        const item = items.find((i) => selection.has(i.key));
        if (item && canModify(item)) {
          keyHandledAt = e.timeStamp;
          setRenaming(item);
        }
      }
      if (e.key === "a" && e.ctrlKey && mode !== "row") {
        e.preventDefault();
        setSelection(items);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [items, mode, selection, setSelection, clearSelection]);

  const onClick = (e: React.MouseEvent, item: CardItem, index: number) => {
    e.stopPropagation();
    if (e.shiftKey && anchorKey) {
      const a = items.findIndex((i) => i.key === anchorKey);
      if (a >= 0) {
        const [from, to] = a < index ? [a, index] : [index, a];
        const range = items.slice(from, to + 1);
        setSelection(e.ctrlKey ? [...selection.values(), ...range] : range, anchorKey);
        return;
      }
    }
    if (e.ctrlKey) {
      const next = new Map(selection);
      if (next.has(item.key)) next.delete(item.key);
      else next.set(item.key, item);
      setSelection([...next.values()], item.key);
      return;
    }
    setSelection([item], item.key);
  };

  const onContextMenu = (e: React.MouseEvent, item: CardItem) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selection.has(item.key)) setSelection([item], item.key);
    setMenu({ x: e.clientX, y: e.clientY, item });
  };

  const menuItems = (item: CardItem): MenuItem[] => {
    const targets = selection.has(item.key) && selection.size > 1 ? [...selection.values()] : [item];
    const multi = targets.length > 1;
    const watched = item.video?.isWatched;
    const onlineTargets = targets.filter(canModify);
    const offlineTargets = targets.filter(canForget);
    return [
      ...(item.match
        ? [
            {
              label: `Play from ${formatDuration(item.match.atS)}`,
              icon: <Play className="size-3.5" />,
              onClick: () => playItem(item, { startS: item.match!.atS }),
              disabled: multi,
            },
          ]
        : []),
      { label: "Play", icon: <Play className="size-3.5" />, onClick: () => playItem(item), disabled: multi },
      ...(item.video?.lastPositionS
        ? [{ label: "Play from start", icon: <RotateCcw className="size-3.5" />, onClick: () => playItem(item, { fromStart: true }), disabled: multi }]
        : []),
      ...(item.subtitles.length > 1 && !multi
        ? [
            {
              label: "Play with subtitle",
              icon: <Captions className="size-3.5" />,
              submenu: item.subtitles.map((s) => ({
                label: s.lang ? `${s.lang.toUpperCase()} — ${s.name}` : s.name,
                onClick: () => playItem(item, { subtitle: s.path }),
              })),
            },
          ]
        : []),
      {
        label: "Link subtitle…",
        icon: <Captions className="size-3.5" />,
        disabled: multi,
        onClick: () => pickAndLinkSubtitle(qc, item),
      },
      { separator: true, label: "" },
      {
        label: multi ? `Edit tags (${targets.length})…` : "Edit tags…",
        icon: <Tags className="size-3.5" />,
        onClick: () => setPicker({ x: menu?.x ?? 0, y: menu?.y ?? 0, items: targets }),
      },
      {
        label: multi ? `Edit people (${targets.length})…` : "Edit people…",
        icon: <Users className="size-3.5" />,
        onClick: () => setPeoplePicker({ x: menu?.x ?? 0, y: menu?.y ?? 0, items: targets }),
      },
      !multi && item.videoId != null && watchlist.videoIds.has(item.videoId)
        ? {
            label: "Remove from watchlist",
            icon: <ListX className="size-3.5" />,
            onClick: () => removeFromWatchlist({ videoIds: [item.videoId!] }),
          }
        : {
            label: multi ? `Add ${targets.length} to watchlist` : "Add to watchlist",
            icon: <ListPlus className="size-3.5" />,
            onClick: () => addToWatchlist({ videos: targets }),
          },
      ...(() => {
        const sub = buildPlaylistSubmenu({
          playlists,
          excludeId: DEFAULT_PLAYLIST_ID,
          multi,
          label: multi ? `Add ${targets.length} to playlist` : "Add to playlist",
          isIn: (pid) => memberships.hasVideo(pid, item.videoId),
          onAdd: (pl) => addToWatchlist({ videos: targets, playlistId: pl.id, playlistName: pl.name }),
          onRemove:
            !multi && item.videoId != null
              ? (pl) => removeFromWatchlist({ videoIds: [item.videoId!], playlistId: pl.id, playlistName: pl.name })
              : undefined,
        });
        return sub ? [sub] : [];
      })(),
      {
        label: watched && !multi ? "Mark as unwatched" : "Mark as watched",
        icon: watched && !multi ? <Circle className="size-3.5" /> : <CircleCheck className="size-3.5" />,
        onClick: () => markWatched(targets, !(watched && !multi)),
      },
      ...(multi ? [{ label: "Mark as unwatched", icon: <Circle className="size-3.5" />, onClick: () => markWatched(targets, false) }] : []),
      {
        label: "Go to folder",
        icon: <Folder className="size-3.5" />,
        disabled:
          multi || !item.path || item.video?.online === false || parentFolder(item.path).toLowerCase() === currentFolder,
        onClick: () => item.path && navigate(browseUrl(parentFolder(item.path), item.path)),
      },
      {
        label: "Go to folder in new tab",
        icon: <ExternalLink className="size-3.5" />,
        disabled: multi || !item.path || item.video?.online === false,
        onClick: () => item.path && useTabs.getState().openTab(browseUrl(parentFolder(item.path), item.path), { afterActive: true }),
      },
      {
        label: "Rename…",
        icon: <Pencil className="size-3.5" />,
        disabled: multi || !canModify(item),
        onClick: () => setRenaming(item),
      },
      {
        label: "Show in Explorer",
        icon: <FolderOpen className="size-3.5" />,
        disabled: multi || !item.path || item.video?.online === false,
        onClick: () => item.path && api.revealInExplorer(item.path).catch(toastError),
      },
      { separator: true, label: "" },
      ...(onlineTargets.length > 0 || offlineTargets.length === 0
        ? [
            {
              label: multi ? `Delete ${onlineTargets.length || targets.length} files…` : "Delete…",
              icon: <Trash2 className="size-3.5" />,
              danger: true,
              disabled: onlineTargets.length === 0,
              onClick: () => setDeleting(onlineTargets.map((t) => t.path!)),
            },
          ]
        : []),
      ...(offlineTargets.length > 0
        ? [
            {
              label:
                offlineTargets.length === 1 && !multi
                  ? "Remove from library…"
                  : onlineTargets.length > 0
                    ? `Remove ${offlineTargets.length} offline from library…`
                    : `Remove ${offlineTargets.length} from library…`,
              icon: <Trash2 className="size-3.5" />,
              danger: true,
              onClick: () => setForgetting(offlineTargets),
            },
          ]
        : []),
      ...(extraMenu ? [{ separator: true, label: "" }, ...extraMenu(item)] : []),
    ];
  };

  const renderCard = (item: CardItem, i: number) => {
    const props = {
      item,
      showLocation,
      hideTagId,
      selected: selection.has(item.key),
      onClick: (e: React.MouseEvent) => onClick(e, item, i),
      onDoubleClick: () => playItem(item, item.match ? { startS: item.match.atS } : {}),
      onContextMenu: (e: React.MouseEvent) => onContextMenu(e, item),
      onTagsClick: (e: React.MouseEvent) => {
        e.stopPropagation();
        setPicker({ x: e.clientX, y: e.clientY, items: selection.has(item.key) ? [...selection.values()] : [item] });
      },
    };
    return mode === "list" ? <VideoRow key={item.key} {...props} /> : <VideoCard key={item.key} {...props} />;
  };
  // Long lists only render what's near the screen; short ones stay plain markup.
  const virtual = mode !== "row" && items.length > VIRTUALIZE_FROM;
  const cards = virtual ? null : items.map(renderCard);

  return (
    <>
      {mode === "list" ? (
        <div className="surface-card overflow-hidden rounded-xl border border-zinc-800/85 bg-zinc-900/35">
          <div className="grid grid-cols-[1fr_5rem_4.5rem_5rem_minmax(6rem,14rem)_2rem] gap-3 border-b border-zinc-800/90 bg-zinc-900/70 px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">
            <span>Name</span>
            <span className="text-right">Duration</span>
            <span>Quality</span>
            <span className="text-right">Size</span>
            <span>Tags</span>
            <span />
          </div>
          {virtual ? (
            <VirtualRows
              count={items.length}
              estimateSize={LIST_ROW_HEIGHT}
              renderRow={(i) => (
                // Each row sits in its own wrapper, so the divider goes there instead of on the row.
                <div className={clsx(i < items.length - 1 && "border-b border-zinc-800/60")}>{renderCard(items[i], i)}</div>
              )}
            />
          ) : (
            cards
          )}
        </div>
      ) : mode === "row" ? (
        <ScrollRow className="-mx-1 flex gap-4 px-1 pb-1 pt-1 [&>*]:w-64 [&>*]:shrink-0">
          {renderRowItems ? renderRowItems(renderCard) : cards}
        </ScrollRow>
      ) : virtual ? (
        <VirtualCardGrid items={items} minWidth={cardWidth} renderCard={renderCard} />
      ) : (
        <div className="grid gap-x-4 gap-y-5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${cardWidth}px, 1fr))` }}>
          {cards}
        </div>
      )}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu.item)} onClose={() => setMenu(null)} />}
      {picker && <TagPicker {...picker} onClose={() => setPicker(null)} />}
      {peoplePicker && <PersonPicker {...peoplePicker} onClose={() => setPeoplePicker(null)} />}
      {deleting && <DeleteDialog paths={deleting} hasVideos onClose={() => setDeleting(null)} />}
      {forgetting && (
        <ConfirmDialog
          title={
            forgetting.length === 1
              ? `Remove "${forgetting[0].name}" from library?`
              : `Remove ${forgetting.length} videos from library?`
          }
          message="Removes these offline records from Cinedex's database along with their labels, watch history and watchlist entries. No files on disk are touched — if their drive is connected later, browsing or scanning will add them back."
          confirmLabel={forgetting.length === 1 ? "Remove from library" : `Remove ${forgetting.length} videos`}
          danger
          onConfirm={() => {
            const ids = forgetting.map((t) => t.videoId!).filter((id) => id != null);
            api
              .forgetVideos(ids)
              .then((n) => {
                clearSelection();
                qc.invalidateQueries();
                useUi.getState().toast(`Removed ${n} video${n === 1 ? "" : "s"} from the library`);
              }, toastError);
          }}
          onClose={() => setForgetting(null)}
        />
      )}
      {renaming?.path && (
        <RenameDialog
          path={renaming.path}
          isVideo
          subtitleCount={renaming.source === "folder" ? renaming.subtitles.length : undefined}
          onClose={() => setRenaming(null)}
        />
      )}
    </>
  );
}

/**
 * Why an unplayable video can't be played: its drive isn't connected, or the drive is there and
 * the file is gone (deleted or moved outside Cinedex; Drives can clear those out).
 */
export function useOfflineReason(path: string | null | undefined): { missing: boolean; label: string } {
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives, staleTime: 15_000 });
  const letter = path?.match(/^[A-Za-z]:/)?.[0]?.toUpperCase();
  const connected = !!letter && drives.some((d) => d.path.toUpperCase().startsWith(letter));
  if (connected) return { missing: true, label: "File missing" };
  return { missing: false, label: letter ? `${letter} not connected` : "Not connected" };
}

/** Drive the video lives on, e.g. "Media (D:)"; just the letter if that drive isn't connected. */
function DriveBadge({ path }: { path: string | null }) {
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives, staleTime: 15_000 });
  const letter = path?.match(/^[A-Za-z]:/)?.[0]?.toUpperCase();
  if (!letter) return null;
  const drive = drives.find((d) => d.path.toUpperCase().startsWith(letter));
  return (
    <span
      title={drive ? `On ${drive.label} (${letter})` : `On drive ${letter} (not connected)`}
      className={clsx(
        "inline-flex max-w-full items-center gap-1 rounded bg-zinc-800 px-1.5 py-px text-xs font-medium",
        drive ? "text-zinc-300" : "text-subtle",
      )}
    >
      <HardDrive className="size-3 shrink-0" />
      <span className="truncate">{drive ? `${drive.label} (${letter})` : letter}</span>
    </span>
  );
}

/** Folder the video is in; clicking opens it in the app with the video highlighted. */
function FolderChip({ item }: { item: CardItem }) {
  const navigate = useNavigate();
  if (!item.path) return null;
  const folder = parentFolder(item.path);
  const offline = item.video?.online === false;
  return (
    <button
      disabled={offline}
      onClick={(e) => {
        e.stopPropagation();
        const url = browseUrl(folder, item.path!);
        if (handleCtrlNewTab(e, url)) return;
        navigate(url);
      }}
      {...(!offline ? middleClickTab(browseUrl(folder, item.path!)) : {})}
      onDoubleClick={(e) => e.stopPropagation()}
      title={offline ? `${folder} (not available)` : `Open ${folder}`}
      className="inline-flex max-w-full items-center gap-1 rounded bg-zinc-800 px-1.5 py-px text-xs font-medium text-zinc-300 hover:bg-violet-600/40 hover:text-white disabled:pointer-events-none disabled:text-subtle"
    >
      <Folder className="size-3 shrink-0 text-amber-400/80" />
      <span className="truncate">{folderName(folder)}</span>
    </button>
  );
}

/** "F: · Travel" in the card's facts line; the folder opens with the video highlighted. */
function LocationText({ item }: { item: CardItem }) {
  const navigate = useNavigate();
  if (!item.path) return null;
  const folder = parentFolder(item.path);
  const offline = item.video?.online === false;
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <span aria-hidden="true">·</span>
      <span className="shrink-0">{item.path.slice(0, 2).toUpperCase()}</span>
      <button
        disabled={offline}
        onClick={(e) => {
          e.stopPropagation();
          const url = browseUrl(folder, item.path!);
          if (handleCtrlNewTab(e, url)) return;
          navigate(url);
        }}
        {...(!offline ? middleClickTab(browseUrl(folder, item.path!)) : {})}
        onDoubleClick={(e) => e.stopPropagation()}
        title={offline ? `${folder} (not available)` : `Open ${folder}`}
        className="min-h-0 min-w-0 truncate leading-4 hover:text-zinc-200 hover:underline disabled:pointer-events-none"
      >
        {folderName(folder)}
      </button>
    </span>
  );
}

function LocationBadges({ item }: { item: CardItem }) {
  return (
    <>
      <DriveBadge path={item.path} />
      <FolderChip item={item} />
    </>
  );
}

function visibleTags(item: CardItem, hideTagId?: number) {
  return (item.video?.tags ?? []).filter((t) => t.id !== hideTagId);
}

interface CardProps {
  item: CardItem;
  selected: boolean;
  onClick: (e: React.MouseEvent) => void;
  onDoubleClick: () => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onTagsClick: (e: React.MouseEvent) => void;
  showLocation?: boolean;
  hideTagId?: number;
}

function Thumb({
  item,
  className,
  zoom,
  children,
  ...mouse
}: {
  item: CardItem;
  className?: string;
  zoom?: boolean;
  children?: ReactNode;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  onMouseMove?: (e: React.MouseEvent<HTMLDivElement>) => void;
}) {
  // A visual-search match shows the frame that matched; the thumbnail if that's gone.
  const own = thumbSrc(item.video);
  const [matchFailed, setMatchFailed] = useState(false);
  const src = item.match?.frameUrl && !matchFailed ? item.match.frameUrl : own;
  // Remember which URL failed, so a new URL (e.g. once the thumbnail exists) is tried again.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = !!src && failedSrc === src;
  return (
    <div
      className={clsx(
        "relative overflow-hidden bg-gradient-to-br from-zinc-800/90 to-zinc-900 ring-1 ring-inset ring-white/[0.06]",
        className,
      )}
      {...mouse}
    >
      {src && !failed ? (
        <img
          src={src}
          onError={() => (src === item.match?.frameUrl ? setMatchFailed(true) : setFailedSrc(src))}
          className={clsx(
            "size-full object-cover",
            zoom && "transition-transform duration-300 ease-out group-hover:scale-[1.035]",
          )}
          draggable={false}
          loading="lazy"
          decoding="async"
        />
      ) : (
        <div className="flex size-full items-center justify-center text-subtle">
          <Film className="size-8 opacity-75" strokeWidth={1.5} />
        </div>
      )}
      {children}
    </div>
  );
}

const MAX_SUB_CHIPS = 3;

/** One chip per subtitle file; each can be dragged out to a player such as VLC. */
function SubtitleBadges({ item, overlay }: { item: CardItem; overlay?: boolean }) {
  if (!item.subtitles.length) return null;
  const shown = item.subtitles.slice(0, MAX_SUB_CHIPS);
  const rest = item.subtitles.slice(MAX_SUB_CHIPS);
  const chip = clsx(
    "inline-flex cursor-grab items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition-colors active:cursor-grabbing",
    overlay
      ? "bg-black/80 font-semibold text-zinc-100 ring-1 ring-white/10 hover:bg-black/90"
      : "bg-zinc-800 text-zinc-300 hover:bg-zinc-700 hover:text-zinc-100",
  );
  return (
    <>
      {shown.map((s) => {
        const label = s.lang?.toUpperCase() ?? "SRT";
        return (
          <span key={s.path} title={`${s.name}\nDrag to a player to load it`} onMouseDown={dragOutHandler([s.path], label)} className={chip}>
            <Captions className="size-3" />
            {label}
          </span>
        );
      })}
      {rest.length > 0 && (
        <span
          title={`${rest.map((s) => s.name).join("\n")}\nDrag to a player to load them`}
          onMouseDown={dragOutHandler(rest.map((s) => s.path), `${rest.length} subtitles`)}
          className={chip}
        >
          +{rest.length}
        </span>
      )}
    </>
  );
}

/** Labels as one compact chip for the card's hover layer: the first label's name, then "+N". */
function LabelSummary({ tags, onClick }: { tags: Tag[]; onClick: (e: React.MouseEvent) => void }) {
  const first = tags[0];
  return (
    <button
      onClick={onClick}
      onDoubleClick={(e) => e.stopPropagation()}
      title={tags.length ? `${tags.map((t) => t.name).join(", ")}\nClick to edit labels` : "Add labels"}
      className="inline-flex max-w-full items-center gap-1 rounded-md bg-black/80 px-1.5 py-0.5 text-[11px] font-semibold text-zinc-100 ring-1 ring-white/10 transition-colors hover:bg-black/90"
    >
      {first ? (
        <>
          <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: first.color }} />
          <span className="truncate">{first.name}</span>
          {tags.length > 1 && <span className="text-zinc-300">+{tags.length - 1}</span>}
        </>
      ) : (
        <>
          <Tags className="size-3" /> Label
        </>
      )}
    </button>
  );
}

function OfflineBadge({ path }: { path: string | null }) {
  const why = useOfflineReason(path);
  return (
    <span
      className={clsx(
        "absolute bottom-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/85 px-2 py-0.5 text-xs font-semibold ring-1 ring-white/10",
        why.missing ? "text-red-300" : "text-amber-400",
      )}
      title={why.missing ? "The drive is connected but the file isn't there. Clear these out from Tools → Drives." : undefined}
    >
      {why.missing ? <FileX2 className="size-3.5" /> : <HardDrive className="size-3.5" />}
      {why.label}
    </span>
  );
}

function VideoCard({ item, selected, onClick, onDoubleClick, onContextMenu, onTagsClick, showLocation, hideTagId }: CardProps) {
  const v = item.video;
  const tags = visibleTags(item, hideTagId);
  const progress = progressOf(v);
  const res = resolutionLabel(v?.width ?? null, v?.height ?? null);
  const offline = v?.online === false;
  const facts = [res, item.size > 0 ? formatSize(item.size) : null].filter(Boolean).join(" · ");
  const resumeAt = !v?.isWatched && progress != null && progress > 0.01 && progress < 0.9 ? v!.lastPositionS : null;
  // Hover preview: after a short rest, moving across the image steps through frames of the video.
  const scrub = useFrameScrub(v, !offline);
  return (
    <div
      data-key={item.key}
      data-nav="video"
      data-selected={selected}
      tabIndex={-1}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className="group cursor-pointer outline-none focus-visible:rounded-lg focus-visible:ring-2 focus-visible:ring-violet-400 focus-visible:ring-offset-2 focus-visible:ring-offset-zinc-950"
    >
      <Thumb
        item={item}
        zoom={!scrub.scrubbing}
        {...scrub.handlers}
        className={clsx(
          "aspect-video rounded-xl shadow-md shadow-black/30 outline outline-2 outline-offset-2 transition-[outline-color,box-shadow] duration-200",
          selected
            ? "outline-violet-500 shadow-lg shadow-violet-950/40"
            : "outline-transparent group-hover:outline-violet-500/60 group-hover:shadow-lg group-hover:shadow-black/50",
        )}
      >
        <FrameScrubImages scrub={scrub} />
        {/* Soft bottom vignette keeps duration and progress crisp over bright frames. */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t from-black/75 via-black/20 to-transparent" />
        {/* Selected: a filled check, not just the outline, so it doesn't rest on colour alone. */}
        {selected && (
          <span className="absolute left-2 top-2 z-10 flex size-[22px] items-center justify-center rounded-md bg-violet-500 text-white shadow-md ring-1 ring-white/25" aria-hidden="true">
            <Check className="size-3.5" strokeWidth={3} />
          </span>
        )}
        {/* At rest the image only carries length, progress and the watched mark. */}
        {v?.isWatched && (
          <span
            className="absolute right-2 top-2 flex size-[22px] items-center justify-center rounded-full bg-black/80 ring-1 ring-emerald-400/35"
            title="Watched"
          >
            <Check className="size-3.5 text-emerald-400" strokeWidth={3} />
          </span>
        )}
        {v?.durationS != null && (
          <span
            className={clsx(
              "absolute right-2 rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-zinc-50 ring-1 ring-white/10",
              item.match && !scrub.frame ? "bg-violet-600/95" : "bg-black/80",
              scrub.scrubbing ? "bottom-3.5" : "bottom-2",
            )}
            title={item.match && !scrub.frame ? `Matches at ${formatDuration(item.match.atS)}; play starts there` : undefined}
          >
            {scrub.frame
              ? `${formatDuration(scrub.frame.atS)} / ${formatDuration(v.durationS)}`
              : item.match
                ? `${formatDuration(item.match.atS)} / ${formatDuration(v.durationS)}`
                : formatDuration(v.durationS)}
          </span>
        )}
        <FrameScrubBars scrub={scrub} />
        {/* Offline stays readable: a labelled badge instead of a faded, grey card. */}
        {offline && <OfflineBadge path={item.path} />}
        {/* Hover layer: play, plus subtitles (drag them to a player) and labels. */}
        {!offline && (
          <>
            <div className="pointer-events-none absolute inset-0 bg-black/25 opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100" />
            <button
              onClick={(e) => {
                e.stopPropagation();
                playItem(item, item.match ? { startS: item.match.atS } : {});
              }}
              className="absolute inset-0 m-auto flex size-11 scale-90 cursor-pointer items-center justify-center rounded-full bg-violet-600/95 text-white opacity-0 shadow-lg shadow-black/50 ring-1 ring-white/25 transition-[transform,opacity,background-color] duration-200 group-hover:scale-100 group-hover:opacity-100 group-focus-visible:scale-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:scale-100 group-has-[:focus-visible]:opacity-100 hover:!scale-110 hover:bg-violet-500"
              title={item.match ? `Play from ${formatDuration(item.match.atS)}` : progress && progress < 0.9 ? "Resume" : "Play"}
            >
              <Play className="ml-0.5 size-4 fill-current" />
            </button>
            <div
              className={clsx(
                "absolute right-8 top-2 flex items-center gap-1 overflow-hidden opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100 [&>*]:shrink-0",
                // Beside the selected check rather than on top of it.
                selected ? "left-9" : "left-2",
              )}
            >
              <SubtitleBadges item={item} overlay />
              <LabelSummary tags={tags} onClick={onTagsClick} />
            </div>
          </>
        )}
        {progress != null && progress > 0.01 && !scrub.scrubbing && !scrub.loading && (
          <div className="absolute inset-x-0 bottom-0 h-1 bg-black/60">
            <div
              className="h-full bg-gradient-to-r from-violet-600 to-violet-400 shadow-[0_0_8px_var(--color-violet-500)]"
              style={{ width: `${progress * 100}%` }}
            />
          </div>
        )}
      </Thumb>
      {/* Fixed height (one title line, one line of facts), so every card in a grid is the
          same size: long lists can then be scrolled back to exactly where you were. */}
      <div className="mt-2 h-[38px] overflow-hidden px-0.5">
        <div
          className={clsx(
            "truncate text-sm font-medium leading-5 transition-colors",
            selected ? "text-violet-200" : "text-zinc-200 group-hover:text-zinc-50",
          )}
          title={item.name}
        >
          {item.name}
        </div>
        {/* Quality, size and drive always; the folder where views mix folders; resume time once started. */}
        <div className="mt-0.5 flex items-center gap-1.5 overflow-hidden whitespace-nowrap text-[13px] leading-4 text-zinc-400">
          {facts && <span className="shrink-0">{facts}</span>}
          {showLocation ? <LocationText item={item} /> : item.path && <span className="shrink-0">· {item.path.slice(0, 2).toUpperCase()}</span>}
          {resumeAt != null && <span className="shrink-0 text-violet-300">· resume {formatDuration(resumeAt)}</span>}
        </div>
      </div>
    </div>
  );
}

function VideoRow({ item, selected, onClick, onDoubleClick, onContextMenu, onTagsClick, showLocation, hideTagId }: CardProps) {
  const v = item.video;
  const tags = visibleTags(item, hideTagId);
  const progress = progressOf(v);
  const res = resolutionLabel(v?.width ?? null, v?.height ?? null);
  const offline = v?.online === false;
  return (
    <div
      data-key={item.key}
      data-nav="video"
      data-selected={selected}
      tabIndex={-1}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
      className={clsx(
        "group relative grid cursor-pointer outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-violet-400 grid-cols-[1fr_5rem_4.5rem_5rem_minmax(6rem,14rem)_2rem] items-center gap-3 border-b border-zinc-800/60 px-3 py-1.5 text-sm last:border-0",
        selected ? "bg-violet-600/15" : "hover:bg-zinc-900/80",
        offline && "opacity-50",
      )}
    >
      {selected && <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-violet-400" />}
      <div className="flex min-w-0 items-center gap-3">
        <Thumb item={item} className="aspect-video w-20 shrink-0 rounded-md">
          {!offline && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                playItem(item, item.match ? { startS: item.match.atS } : {});
              }}
              aria-label={`Play ${item.name}`}
              title="Play"
              className="absolute inset-0 flex items-center justify-center bg-black/45 opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            >
              <span className="flex size-7 items-center justify-center rounded-full bg-violet-600/95 text-white shadow ring-1 ring-white/20">
                <Play className="ml-0.5 size-3.5 fill-current" />
              </span>
            </button>
          )}
          {progress != null && progress > 0.01 && (
            <div className="absolute inset-x-0 bottom-0 h-0.5 bg-black/60">
              <div className="h-full bg-gradient-to-r from-violet-600 to-violet-400" style={{ width: `${progress * 100}%` }} />
            </div>
          )}
        </Thumb>
        <div className="min-w-0">
          <div className={clsx("truncate font-medium transition-colors", selected ? "text-violet-200" : "text-zinc-200 group-hover:text-zinc-50")} title={item.name}>
            {item.name}
          </div>
          <div className="mt-0.5 flex items-center gap-1">
            {showLocation && <LocationBadges item={item} />}
            <SubtitleBadges item={item} />
          </div>
        </div>
      </div>
      <span className="text-right tabular-nums text-zinc-400">{formatDuration(v?.durationS)}</span>
      <span>
        {res && (
          <span
            className={clsx(
              "inline-block rounded-md px-1.5 py-0.5 text-[11px] font-semibold",
              res === "4K"
                ? "bg-violet-500/15 text-violet-300 ring-1 ring-inset ring-violet-500/25"
                : "bg-zinc-800/90 text-zinc-300",
            )}
          >
            {res}
          </span>
        )}
      </span>
      <span className="text-right tabular-nums text-subtle">{formatSize(item.size)}</span>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {tags.map((t) => <TagChip key={t.id} tag={t} small />)}
        <button onClick={onTagsClick} className="text-subtle opacity-0 transition-opacity hover:text-zinc-200 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100" title="Edit tags">
          <Tags className="size-3.5" />
        </button>
      </div>
      <span className="flex justify-center text-emerald-400">{v?.isWatched && <CheckCircle2 className="size-4" />}</span>
    </div>
  );
}

/** Floating actions for the current multi-selection. */
export function BulkBar() {
  const selection = useUi((s) => s.selection);
  const clearSelection = useUi((s) => s.clearSelection);
  const qc = useQueryClient();
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const [peoplePicker, setPeoplePicker] = useState<{ x: number; y: number } | null>(null);
  const [playlistPicker, setPlaylistPicker] = useState<{ x: number; y: number } | null>(null);
  const [forgetting, setForgetting] = useState<CardItem[] | null>(null);
  const markWatched = useMarkWatched();
  const addToWatchlist = useAddToWatchlist();
  const { data: playlists = [] } = usePlaylists();
  // One video gets the detail panel instead.
  if (selection.size <= 1) return null;
  const items = [...selection.values()];
  const offlineItems = items.filter((i) => i.video?.online === false && i.videoId != null);
  return (
    <>
      <div
        onClick={(e) => e.stopPropagation()}
        className="animate-bar-in surface-overlay fixed bottom-5 left-1/2 z-40 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-zinc-700/80 bg-zinc-900/95 p-1.5 pl-3 backdrop-blur-xl"
      >
        <span className="mr-1.5 inline-flex items-center gap-1.5 rounded-lg bg-violet-500/15 px-2.5 py-1 text-xs font-semibold text-violet-200">
          {items.length} selected
        </span>
        <Button variant="ghost" onClick={(e) => setPicker({ x: e.clientX - 120, y: e.clientY - 340 })}>
          <Tags className="size-4" /> Tags
        </Button>
        <Button variant="ghost" onClick={(e) => setPeoplePicker({ x: e.clientX - 120, y: e.clientY - 340 })}>
          <Users className="size-4" /> People
        </Button>
        <Button
          variant="ghost"
          onClick={(e) => {
            if (playlists.length > 1) setPlaylistPicker({ x: e.clientX - 110, y: e.clientY - 260 });
            else addToWatchlist({ videos: items });
          }}
          title={playlists.length > 1 ? "Add to a playlist" : "Add to watchlist"}
        >
          <ListPlus className="size-4" /> {playlists.length > 1 ? "Playlists" : "Watchlist"}
        </Button>
        <Button variant="ghost" onClick={() => markWatched(items, true)}>
          <CircleCheck className="size-4" /> Watched
        </Button>
        <Button variant="ghost" onClick={() => markWatched(items, false)}>
          <Circle className="size-4" /> Unwatched
        </Button>
        {offlineItems.length > 0 && (
          <Button
            variant="ghost"
            className="text-red-300 hover:bg-red-500/15 hover:text-red-200"
            onClick={() => setForgetting(offlineItems)}
            title="Remove offline records from Cinedex's database (touches nothing on disk)"
          >
            <Trash2 className="size-4" /> Remove{offlineItems.length < items.length ? ` ${offlineItems.length} offline` : ""}
          </Button>
        )}
        {items.length === 1 && (
          <Button variant="primary" onClick={() => playItem(items[0])}>
            <Play className="size-4 fill-current" /> Play
          </Button>
        )}
        <button onClick={clearSelection} className="ml-1 rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" title="Clear selection (Esc)">
          <X className="size-4" />
        </button>
      </div>
      {picker && <TagPicker items={items} x={picker.x} y={picker.y} onClose={() => setPicker(null)} />}
      {peoplePicker && <PersonPicker items={items} x={peoplePicker.x} y={peoplePicker.y} onClose={() => setPeoplePicker(null)} />}
      {playlistPicker && (
        <PlaylistPicker videos={items} x={playlistPicker.x} y={playlistPicker.y} onClose={() => setPlaylistPicker(null)} />
      )}
      {forgetting && (
        <ConfirmDialog
          title={`Remove ${forgetting.length} offline video${forgetting.length === 1 ? "" : "s"} from library?`}
          message="Removes these offline records from Cinedex's database along with their labels, watch history and watchlist entries. No files on disk are touched."
          confirmLabel={`Remove ${forgetting.length} video${forgetting.length === 1 ? "" : "s"}`}
          danger
          onConfirm={() => {
            const ids = forgetting.map((t) => t.videoId!).filter((id) => id != null);
            api
              .forgetVideos(ids)
              .then((n) => {
                clearSelection();
                qc.invalidateQueries();
                useUi.getState().toast(`Removed ${n} video${n === 1 ? "" : "s"} from the library`);
              }, toastError);
          }}
          onClose={() => setForgetting(null)}
        />
      )}
    </>
  );
}
