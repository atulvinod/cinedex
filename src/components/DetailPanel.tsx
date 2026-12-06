import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Captions, Check, ChevronDown, Film, FolderOpen, ListChecks, ListPlus, Pencil, Play, Plus, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import type { CardItem, LibraryVideo } from "../api/types";
import { formatDuration, formatSize, formatTotalDuration, fromLibrary, progressOf, relativeTime, resolutionLabel, thumbSrc } from "../lib/format";
import { usePreviewFrames, useSettled } from "../lib/frames";
import { linkSubtitle, pickAndLinkSubtitle, unlinkSubtitle } from "../lib/subtitles";
import { fromHit, useVisualFeature, useVisualStatus } from "../lib/visual";
import { personName } from "../lib/faces";
import { useNavigate } from "react-router-dom";
import {
  useAddToWatchlist,
  usePlaylistMemberships,
  usePlaylists,
  useRemoveFromWatchlist,
  useWatchlistMembership,
} from "../lib/watchlist";
import { toastError, useUi } from "../store";
import { DeleteDialog } from "./DeleteDialog";
import { PersonAvatar, PersonPicker } from "./PersonPicker";
import { PlaylistPicker } from "./PlaylistPicker";
import { RenameDialog } from "./RenameDialog";
import { parentFolder } from "./Sidebar";
import { TagChip, TagPicker } from "./TagPicker";
import { ConfirmDialog } from "./ui";
import { playItem, useMarkWatched, useOfflineReason } from "./VideoGrid";

/** Folder subtitles listed before "Show all". */
const SUGGESTED_SUBS = 5;
const fileName = (path: string) => path.slice(path.lastIndexOf("\\") + 1);
const sessionDate = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const watched = (s: number) => (s < 60 ? (s > 0 ? "<1m" : "—") : formatTotalDuration(s));

/** Sections start open unless listed here; each one remembers being folded on this PC. */
const FOLDED_AT_FIRST = new Set(["Other versions", "History"]);

function readFolded(title: string) {
  try {
    const saved = localStorage.getItem(`detailSection:${title}`);
    return saved ? saved === "folded" : FOLDED_AT_FIRST.has(title);
  } catch {
    return FOLDED_AT_FIRST.has(title);
  }
}

/** A titled part of the panel that folds away, so the panel stays short. */
function Section({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [folded, setFolded] = useState(() => readFolded(title));
  const toggle = () => {
    setFolded(!folded);
    try {
      localStorage.setItem(`detailSection:${title}`, folded ? "open" : "folded");
    } catch {
      /* not remembered this time */
    }
  };
  return (
    <section className="border-t border-zinc-800/80 pt-3">
      <button onClick={toggle} aria-expanded={!folded} className="flex w-full items-center justify-between gap-2 rounded text-left">
        <span className="text-sm font-semibold text-zinc-100">
          {title}
          {count != null && <span className="ml-1.5 font-normal text-zinc-400">{count}</span>}
        </span>
        <ChevronDown className={clsx("size-4 text-subtle transition-transform", folded && "-rotate-90")} />
      </button>
      {!folded && <div className="mt-2.5">{children}</div>}
    </section>
  );
}

function Fact({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="min-w-0 rounded-lg border border-zinc-800/75 bg-zinc-950/45 px-2.5 py-2">
      <dt className="text-[11px] font-medium text-subtle">{label}</dt>
      <dd className="mt-0.5 truncate text-[13px] font-medium text-zinc-100">{value || "—"}</dd>
    </div>
  );
}

const iconBtn = "rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100";

/** Who's in this video (detected faces and manually tagged people). */
function PeopleInVideo({ id, item }: { id: number | null; item: CardItem }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const settled = useSettled(id);
  const { data: people = [] } = useQuery({
    queryKey: ["people", "in-video", id],
    queryFn: () => api.peopleInVideo(id!),
    enabled: id != null && settled,
  });
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);

  const remove = async (personId: number) => {
    if (id == null) return;
    try {
      await api.removePeopleFromVideos([id], [personId]);
      qc.invalidateQueries({ queryKey: ["people"] });
    } catch (e) {
      toastError(e);
    }
  };

  return (
    <Section title="People" count={people.length || undefined}>
      <div className="flex flex-wrap items-start gap-3">
        {people.map((p) => (
          <div key={p.personId} className="group/person relative flex w-16 flex-col items-center gap-1">
            <button
              onClick={() => navigate(`/people/${p.personId}`)}
              className="flex w-full flex-col items-center gap-1"
              title={`${personName({ id: p.personId, name: p.name })}: see every video they're in`}
            >
              <PersonAvatar
                face={p.face}
                name={p.name}
                className="size-14 text-sm outline-2 outline-offset-2 outline-transparent group-hover/person:outline-violet-400"
              />
              <span className={clsx("w-full truncate text-center text-xs", p.name ? "text-zinc-200" : "text-subtle")}>
                {personName({ id: p.personId, name: p.name })}
              </span>
            </button>
            <button
              onClick={() => remove(p.personId)}
              title={`Remove ${personName({ id: p.personId, name: p.name })} from this video`}
              className="absolute -right-0.5 -top-0.5 flex size-5 items-center justify-center rounded-full border border-zinc-700 bg-zinc-900 text-zinc-400 opacity-0 transition hover:border-zinc-500 hover:text-zinc-100 group-hover/person:opacity-100 focus-visible:opacity-100"
            >
              <X className="size-3" />
            </button>
          </div>
        ))}
        <button
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setPicker({ x: r.left - 120, y: r.bottom + 4 });
          }}
          title="Add or edit people"
          aria-label="Add or edit people"
          className="flex size-14 shrink-0 items-center justify-center rounded-full border border-dashed border-zinc-700 text-zinc-400 transition hover:border-zinc-500 hover:text-zinc-200"
        >
          <Plus className="size-5" />
        </button>
      </div>
      {picker && <PersonPicker items={[item]} x={picker.x} y={picker.y} onClose={() => setPicker(null)} />}
    </Section>
  );
}

const LOOKS_LIKE = 6;

/** Videos that look like this one (visual search), once it's been indexed. */
function LooksLike({ id }: { id: number }) {
  const navigate = useNavigate();
  const setSelection = useUi((s) => s.setSelection);
  const { data: status } = useVisualStatus();
  const settled = useSettled(id);
  const { data: hits } = useQuery({
    queryKey: ["visual", "", id],
    queryFn: () => api.visualSimilar(id),
    enabled: status?.model === "ready" && settled,
    staleTime: 60_000,
  });
  if (!hits?.length) return null;
  return (
    <Section title="Looks like this">
      <div className="grid grid-cols-3 gap-1.5">
        {hits.slice(0, LOOKS_LIKE).map((h) => {
          const item = fromHit(h);
          return (
            <button
              key={h.video.id}
              onClick={() => setSelection([item], item.key)}
              onDoubleClick={() => playItem(item, { startS: h.atS })}
              className="aspect-video overflow-hidden rounded outline-2 outline-offset-1 outline-transparent hover:outline-violet-400"
              title={`${h.video.filename}\nClick for details, double-click to play from ${formatDuration(h.atS)}`}
            >
              <img src={item.match!.frameUrl} className="size-full object-cover" draggable={false} loading="lazy" />
            </button>
          );
        })}
      </div>
      <button onClick={() => navigate(`/visual?like=${id}`)} className="mt-1.5 text-xs text-violet-300 hover:text-violet-200">
        See more like this
      </button>
    </Section>
  );
}

/** Another file of the same video: an identical copy, or a version in another quality. */
function VersionRow({ video, path, note }: { video: LibraryVideo; path: string; note: string }) {
  const src = thumbSrc(video);
  return (
    <li className="group flex items-center gap-2.5 py-1.5">
      <div className="aspect-video w-14 shrink-0 overflow-hidden rounded bg-zinc-800">
        {src && <img src={src} className="size-full object-cover" draggable={false} />}
      </div>
      <div className="min-w-0 flex-1" title={path}>
        <div className="truncate text-[13px] text-zinc-200">{path.slice(path.lastIndexOf("\\") + 1)}</div>
        <div className="truncate text-xs text-subtle">{note}</div>
      </div>
      <button onClick={() => playItem({ ...fromLibrary(video), path })} className={iconBtn} title="Play this one">
        <Play className="size-3.5" />
      </button>
      <button onClick={() => api.revealInExplorer(path).catch(toastError)} className={iconBtn} title="Show in Explorer">
        <FolderOpen className="size-3.5" />
      </button>
    </li>
  );
}

/** How long the panel takes to slide in or out, in ms (matches `duration-200`). */
const SLIDE_MS = 200;

/**
 * Everything about the one selected video, in a panel floating over the right of the page. It
 * slides in when one video is selected and back out when the selection clears or grows.
 */
export function DetailPanel() {
  const selection = useUi((s) => s.selection);
  const item: CardItem | null = selection.size === 1 ? [...selection.values()][0] : null;
  // The video shown, kept while the panel slides out so it doesn't empty mid-animation.
  const [shown, setShown] = useState<CardItem | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (item) {
      setShown(item);
      // Start off-screen for one frame, then slide in.
      let raf = requestAnimationFrame(() => (raf = requestAnimationFrame(() => setOpen(true))));
      return () => cancelAnimationFrame(raf);
    }
    setOpen(false);
    const t = setTimeout(() => setShown(null), SLIDE_MS);
    return () => clearTimeout(t);
  }, [item]);

  if (!shown) return null;
  return (
    <div
      className={clsx(
        "surface-overlay fixed bottom-3 right-3 top-[100px] z-30 flex w-[364px] overflow-hidden rounded-2xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-xl transition-transform duration-200 ease-out",
        open ? "translate-x-0" : "translate-x-[calc(100%+1rem)]",
      )}
    >
      <PanelContent item={shown} />
    </div>
  );
}

function PanelContent({ item }: { item: CardItem }) {
  const visualOn = useVisualFeature();
  const clearSelection = useUi((s) => s.clearSelection);
  const qc = useQueryClient();
  const id = item?.videoId ?? item?.video?.id ?? null;
  const { data: details, isFetched } = useQuery({
    queryKey: ["video-details", id],
    queryFn: () => api.videoDetails(id!),
    enabled: id != null,
  });
  const [picker, setPicker] = useState<{ x: number; y: number } | null>(null);
  const [playlistPicker, setPlaylistPicker] = useState<{ x: number; y: number } | null>(null);
  const [peek, setPeek] = useState<number | null>(null);
  const [allSubs, setAllSubs] = useState(false);
  useEffect(() => setAllSubs(false), [id]);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const markWatched = useMarkWatched();
  const addToWatchlist = useAddToWatchlist();
  const removeFromWatchlist = useRemoveFromWatchlist();
  const watchlist = useWatchlistMembership();
  const { data: playlists = [] } = usePlaylists();
  const memberships = usePlaylistMemberships();

  // The video was deleted or forgotten: nothing left to show.
  useEffect(() => {
    if (id != null && isFetched && details === null) clearSelection();
  }, [id, isFetched, details, clearSelection]);

  const v = details?.video ?? item.video;
  const path = v?.path ?? item.path;
  const name = v?.filename ?? item.name;
  const src = thumbSrc(v);
  const progress = progressOf(v);
  const resumable = !!v?.lastPositionS && (progress ?? 0) < 0.9;
  const res = resolutionLabel(v?.width ?? null, v?.height ?? null);
  const quality = [res, v?.codec?.toUpperCase()].filter(Boolean).join(" · ");
  const offline = v?.online === false;
  const why = useOfflineReason(path);
  const onList = id != null && watchlist.videoIds.has(id);
  const memberPlaylistIds = memberships.playlistsForVideo(id);
  const inAnyPlaylist = onList || memberPlaylistIds.length > 0;
  const memberNames = playlists.filter((p) => memberPlaylistIds.includes(p.id)).map((p) => p.name);
  const current = { ...item, path, video: v ?? null };
  // Subtitles in the same folder, as suggestions while none is linked.
  const { data: folderSubs = [] } = useQuery({
    queryKey: ["folder-subtitles", path],
    queryFn: () => api.folderSubtitles(path!),
    enabled: !!path && !offline && isFetched && !details?.subtitleLink,
    staleTime: 10_000,
  });
  // Only once the selection rests, so arrowing through a grid doesn't make frames for every video passed.
  const { data: frames } = usePreviewFrames(v, useSettled(id) && !offline);
  const peeked = peek != null ? frames?.[peek] : undefined;

  const ambientSrc = peeked?.url ?? src;

  return (
    <aside
      aria-label="Video details"
      onClick={(e) => e.stopPropagation()}
      className="relative flex h-full w-full flex-col overflow-hidden"
    >
      {/* Subtle ambient color bleed derived from the video thumbnail. */}
      {ambientSrc && !offline && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-56 overflow-hidden">
          <img
            src={ambientSrc}
            alt=""
            className="size-full scale-125 object-cover opacity-25 blur-3xl saturate-150 transition-opacity duration-300"
            draggable={false}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-zinc-900/35 via-zinc-900/70 to-zinc-900" />
        </div>
      )}

      {/* Sticky header */}
      <div className="relative z-10 flex shrink-0 items-center justify-between border-b border-zinc-800/70 bg-zinc-900/60 px-5 py-3 backdrop-blur-md">
        <span className="text-xs font-semibold uppercase tracking-wider text-subtle">Details</span>
        <button onClick={clearSelection} className={iconBtn} title="Close (Esc)">
          <X className="size-4" />
        </button>
      </div>

      {/* Scrollable body */}
      <div className="relative z-10 flex flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
        <div className="relative aspect-video shrink-0 overflow-hidden rounded-xl bg-gradient-to-br from-zinc-800/90 to-zinc-900 shadow-lg shadow-black/40 ring-1 ring-inset ring-white/10">
          {peeked ? (
            <img src={peeked.url} className="size-full object-cover" draggable={false} />
          ) : src ? (
            <img src={src} className={clsx("size-full object-cover", offline && "opacity-40 grayscale")} draggable={false} />
          ) : (
            <div className="flex size-full items-center justify-center text-subtle">
              <Film className="size-10 opacity-75" strokeWidth={1.5} />
            </div>
          )}
          <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-black/70 via-black/15 to-transparent" />
          {peeked && v?.durationS != null && (
            <span className="absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-zinc-50 ring-1 ring-white/10 backdrop-blur-md">
              {formatDuration(peeked.atS)} / {formatDuration(v.durationS)}
            </span>
          )}
          {progress != null && progress > 0.01 && !peeked && (
            <div className="absolute inset-x-0 bottom-0 h-1 bg-black/60">
              <div
                className="h-full bg-gradient-to-r from-violet-600 to-violet-400 shadow-[0_0_8px_var(--color-violet-500)]"
                style={{ width: `${progress * 100}%` }}
              />
            </div>
          )}
        </div>
        {!!frames?.length && (
          <div className="-mt-2 grid grid-cols-5 gap-1.5" onMouseLeave={() => setPeek(null)}>
            {frames.map((f, i) => (
              <button
                key={f.url}
                onMouseEnter={() => setPeek(i)}
                onClick={() => playItem(current, { startS: f.atS })}
                className={clsx(
                  "aspect-video overflow-hidden rounded-md ring-1 ring-inset transition-all duration-150",
                  peek === i
                    ? "scale-[1.04] ring-2 ring-violet-400 shadow-md"
                    : peek != null
                      ? "opacity-60 ring-white/10 hover:opacity-100"
                      : "ring-white/10 hover:ring-violet-400/80",
                )}
                title={`Play from ${formatDuration(f.atS)}`}
              >
                <img src={f.url} className="size-full object-cover" draggable={false} />
              </button>
            ))}
          </div>
        )}

        <div>
          <h2 className="select-text break-words text-lg font-bold leading-snug tracking-tight text-zinc-50">{name}</h2>
          {path && (
            <div className="mt-1 select-text break-all text-xs text-subtle" title={path}>
              {parentFolder(path)}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button
            disabled={offline}
            onClick={() => playItem(current)}
            className="flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-violet-600 px-3 text-sm font-semibold text-white shadow-sm shadow-violet-950/50 ring-1 ring-inset ring-white/15 transition-all hover:bg-violet-500 active:scale-[0.98] disabled:opacity-40"
          >
            <Play className="size-4 fill-current" />
            {offline ? why.label : resumable ? `Resume from ${formatDuration(v!.lastPositionS!)}` : "Play"}
          </button>
          {resumable && !offline && (
            <button
              onClick={() => playItem(current, { fromStart: true })}
              className="flex size-10 items-center justify-center rounded-xl border border-zinc-700/70 bg-zinc-800/90 text-zinc-200 transition-colors hover:bg-zinc-700"
              title="Play from the start"
            >
              <RotateCcw className="size-4" />
            </button>
          )}
          <button
            onClick={() => markWatched([current], !v?.isWatched)}
            className={clsx(
              "flex size-10 items-center justify-center rounded-xl border transition-colors",
              v?.isWatched
                ? "border-emerald-500/35 bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                : "border-zinc-700/70 bg-zinc-800/90 text-zinc-200 hover:bg-zinc-700",
            )}
            title={v?.isWatched ? "Watched; click to mark unwatched" : "Mark as watched"}
          >
            <Check className="size-4" />
          </button>
          <button
            onClick={(e) => {
              if (playlists.length > 1) {
                const r = e.currentTarget.getBoundingClientRect();
                setPlaylistPicker({ x: r.right - 240, y: r.bottom + 6 });
              } else {
                onList ? removeFromWatchlist({ videoIds: [id!] }) : addToWatchlist({ videos: [current] });
              }
            }}
            className={clsx(
              "relative flex size-10 items-center justify-center rounded-xl border transition-colors",
              inAnyPlaylist
                ? "border-violet-500/35 bg-violet-500/15 text-violet-300 hover:bg-violet-500/25"
                : "border-zinc-700/70 bg-zinc-800/90 text-zinc-200 hover:bg-zinc-700",
            )}
            title={
              playlists.length > 1
                ? memberNames.length
                  ? `In ${memberNames.join(", ")} · click to edit playlists`
                  : "Add to playlists"
                : onList
                  ? "On the watchlist; click to remove"
                  : "Add to watchlist"
            }
          >
            {inAnyPlaylist ? <ListChecks className="size-4" /> : <ListPlus className="size-4" />}
            {memberPlaylistIds.length > 1 && (
              <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-violet-600 px-1 text-center text-[10px] font-semibold leading-4 text-white">
                {memberPlaylistIds.length}
              </span>
            )}
          </button>
        </div>

        <dl className="grid grid-cols-3 gap-2">
          <Fact label="Length" value={v?.durationS != null ? formatDuration(v.durationS) : null} />
          <Fact label="Quality" value={quality} />
          <Fact label="Size" value={formatSize(v?.size ?? item.size)} />
          <Fact label="Added" value={details?.firstSeen ? new Date(details.firstSeen).toLocaleDateString() : null} />
          <Fact label="Last played" value={v?.lastWatchedAt ? relativeTime(v.lastWatchedAt) : "Never"} />
          <Fact label="Played" value={details ? `${details.plays} time${details.plays === 1 ? "" : "s"}` : null} />
        </dl>

        <Section title="Labels">
          <div className="flex flex-wrap items-center gap-1.5">
            {v?.tags.map((t) => <TagChip key={t.id} tag={t} />)}
            <button
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setPicker({ x: r.left - 120, y: r.bottom + 4 });
              }}
              className="rounded-full border border-dashed border-zinc-700 px-2.5 py-0.5 text-xs text-zinc-400 transition-colors hover:border-zinc-500 hover:text-zinc-200"
            >
              {v?.tags.length ? "Edit" : "+ Add"}
            </button>
          </div>
        </Section>

        <Section title="Subtitle">
          {details?.subtitleLink ? (
            <div className="flex items-center gap-2 rounded-xl border border-zinc-800/90 bg-zinc-950/40 px-2.5 py-2">
              <Captions className={clsx("size-4 shrink-0", details.subtitleLink.exists ? "text-sky-400" : "text-amber-400")} />
              <div className="min-w-0 flex-1" title={details.subtitleLink.path}>
                <div className="truncate text-[13px] text-zinc-200">{fileName(details.subtitleLink.path)}</div>
                <div className={clsx("truncate text-xs", details.subtitleLink.exists ? "text-subtle" : "text-amber-300")}>
                  {details.subtitleLink.exists ? "Loads every time this video plays" : "File not found: moved, deleted or its drive isn't connected"}
                </div>
              </div>
              <button onClick={() => pickAndLinkSubtitle(qc, current)} className={iconBtn} title="Link a different subtitle">
                <Pencil className="size-3.5" />
              </button>
              <button onClick={() => id != null && unlinkSubtitle(qc, id)} className={iconBtn} title="Unlink">
                <X className="size-3.5" />
              </button>
            </div>
          ) : (
            <div className="space-y-2">
              {/* Subtitles in the video's folder, its own first: one click links one. */}
              {folderSubs.length > 0 && (
                <ul className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/90 bg-zinc-950/35">
                  {(allSubs ? folderSubs : folderSubs.slice(0, SUGGESTED_SUBS)).map((s) => (
                    <li key={s.path}>
                      <button
                        onClick={() => linkSubtitle(qc, current, s.path)}
                        className="group/sub flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors hover:bg-zinc-800/60"
                        title={`${s.path}
Link it: load it every time this video plays`}
                      >
                        <Captions className={clsx("size-3.5 shrink-0", s.matches ? "text-sky-400" : "text-subtle")} />
                        <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-200">{s.name}</span>
                        {s.matches && (
                          <span className="shrink-0 rounded bg-sky-500/15 px-1.5 text-xs font-medium text-sky-300">
                            {s.lang ? s.lang.toUpperCase() : "Same name"}
                          </span>
                        )}
                        <span className="shrink-0 text-xs text-violet-300 opacity-0 group-hover/sub:opacity-100 group-focus-visible/sub:opacity-100 group-has-[:focus-visible]/sub:opacity-100">Link</span>
                      </button>
                    </li>
                  ))}
                  {folderSubs.length > SUGGESTED_SUBS && (
                    <li>
                      <button
                        onClick={() => setAllSubs((a) => !a)}
                        className="w-full px-2.5 py-1.5 text-left text-xs text-subtle hover:text-zinc-300"
                      >
                        {allSubs ? "Show fewer" : `Show all ${folderSubs.length} in this folder`}
                      </button>
                    </li>
                  )}
                </ul>
              )}
              <button
                onClick={() => pickAndLinkSubtitle(qc, current)}
                className="rounded-full border border-dashed border-zinc-700 px-2.5 py-0.5 text-xs text-zinc-400 transition-colors hover:border-zinc-500 hover:text-zinc-200"
                title="Choose a subtitle file to load every time this video plays"
              >
                + Link a subtitle…
              </button>
            </div>
          )}
        </Section>

        {details && details.copies.length + details.versions.length > 0 && v && (
          <Section title="Other versions" count={details.copies.length + details.versions.length}>
            <ul className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/90 bg-zinc-950/35 px-2.5">
              {details.copies.map((p) => (
                <VersionRow key={p} video={v} path={p} note={`Identical copy · on ${p.slice(0, 2).toUpperCase()}`} />
              ))}
              {details.versions.map((o) => (
                <VersionRow
                  key={o.id}
                  video={o}
                  path={o.path!}
                  note={[resolutionLabel(o.width, o.height), formatSize(o.size), `on ${o.path!.slice(0, 2).toUpperCase()}`].filter(Boolean).join(" · ")}
                />
              ))}
            </ul>
          </Section>
        )}

        <PeopleInVideo id={id} item={current} />

        {id != null && visualOn && <LooksLike id={id} />}

        {!!details?.history.length && (
          <Section title="History" count={details.history.length}>
            <ul className="space-y-1 text-[13px]">
              {details.history.map((s) => (
                <li key={s.startedAt} className="flex justify-between gap-3">
                  <span className="text-zinc-300">{sessionDate(s.startedAt)}</span>
                  <span className="text-subtle">watched {watched(s.seconds)}</span>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </div>

      {/* Sticky footer actions */}
      <div className="relative z-10 flex shrink-0 gap-1.5 border-t border-zinc-800/80 bg-zinc-900/85 px-5 py-3 backdrop-blur-md">
        <button
          disabled={!path || offline}
          onClick={() => setRenaming(true)}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 py-1.5 text-[13px] text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
        >
          <Pencil className="size-3.5" /> Rename
        </button>
        <button
          disabled={!path || offline}
          onClick={() => path && api.revealInExplorer(path).catch(toastError)}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/70 py-1.5 text-[13px] text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-40"
        >
          <FolderOpen className="size-3.5" /> Show
        </button>
        {offline && id != null ? (
          <button
            onClick={() => setForgetting(true)}
            title="Remove this offline record from Cinedex's database (touches nothing on disk)"
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-red-950/90 bg-red-950/20 py-1.5 text-[13px] text-red-300 transition-colors hover:border-red-500/40 hover:bg-red-500/15"
          >
            <Trash2 className="size-3.5" /> Remove
          </button>
        ) : (
          <button
            disabled={!path || offline}
            onClick={() => setDeleting(true)}
            className="flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-red-950/90 bg-red-950/20 py-1.5 text-[13px] text-red-300 transition-colors hover:border-red-500/40 hover:bg-red-500/15 disabled:opacity-40"
          >
            <Trash2 className="size-3.5" /> Delete
          </button>
        )}
      </div>

      {picker && <TagPicker items={[current]} x={picker.x} y={picker.y} onClose={() => setPicker(null)} />}
      {playlistPicker && (
        <PlaylistPicker videos={[current]} x={playlistPicker.x} y={playlistPicker.y} onClose={() => setPlaylistPicker(null)} />
      )}
      {renaming && path && (
        <RenameDialog
          path={path}
          isVideo
          subtitleCount={item.source === "folder" ? item.subtitles.length : undefined}
          onClose={() => setRenaming(false)}
        />
      )}
      {deleting && path && <DeleteDialog paths={[path]} hasVideos onClose={() => setDeleting(false)} />}
      {forgetting && id != null && (
        <ConfirmDialog
          title={`Remove "${name}" from library?`}
          message="Removes this offline record from Cinedex's database along with its labels, watch history and watchlist entry. No files on disk are touched."
          confirmLabel="Remove from library"
          danger
          onConfirm={() => {
            api
              .forgetVideos([id])
              .then(() => {
                clearSelection();
                qc.invalidateQueries();
                useUi.getState().toast("Removed video from the library");
              }, toastError);
          }}
          onClose={() => setForgetting(false)}
        />
      )}
    </aside>
  );
}
