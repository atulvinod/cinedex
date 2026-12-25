import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowLeft, Camera, Check, Eye, EyeOff, ListPlus, Merge, MoreHorizontal, PanelRightOpen, Pencil, Play, Plus, RotateCcw, Shuffle, Tags, UserMinus, Users, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Link, parsePath, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import type { Appearance, CardItem, Tag } from "../api/types";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { MergePeopleDialog } from "../components/MergePeopleDialog";
import { PersonAvatar } from "../components/PersonPicker";
import { PersonTagPicker } from "../components/PersonTagPicker";
import { Skeleton, VideoGridSkeleton } from "../components/Skeleton";
import { Button, ContextMenu, EmptyState, Modal, SelectMenu } from "../components/ui";
import { playItem, VideoGrid } from "../components/VideoGrid";
import { faceUrl, fromAppearance, personName } from "../lib/faces";
import { formatTotalDuration, fromLibrary, progressOf, relativeTime } from "../lib/format";
import { useAddToWatchlist } from "../lib/watchlist";
import { toastError, useUi } from "../store";
import { useTabs } from "../tabs";

function RenameDialog({ id, name, onClose }: { id: number; name: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(name ?? "");
  const save = () =>
    api
      .renamePerson(id, value.trim() || null)
      .then(() => qc.invalidateQueries({ queryKey: ["people"] }))
      .then(onClose, toastError);
  return (
    <Modal title={name ? "Rename" : "Name this person"} onClose={onClose}>
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder="Name"
        className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-violet-500"
      />
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={save}>
          Save
        </Button>
      </div>
    </Modal>
  );
}

function CoverDialog({
  id,
  current,
  faces,
  onClose,
}: {
  id: number;
  current: string;
  faces: Appearance[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const pick = (cover: string | null) =>
    api
      .setPersonCover(id, cover)
      .then(() => {
        qc.invalidateQueries({ queryKey: ["people"] });
        toast(cover ? "Updated face thumbnail" : "Reset to clearest face");
      })
      .then(onClose, toastError);

  return (
    <Modal title="Choose face thumbnail" onClose={onClose} width="max-w-xl">
      <p className="mb-3 text-xs text-zinc-400">Pick which detected face represents this person across Cinedex.</p>
      <div className="grid max-h-96 grid-cols-4 gap-3 overflow-y-auto p-1 sm:grid-cols-5">
        {faces.map((a) => {
          const active = a.face === current;
          return (
            <button
              key={a.id}
              onClick={() => pick(a.face)}
              title={a.video.filename}
              className={clsx(
                "group relative aspect-square overflow-hidden rounded-xl outline-none transition",
                active
                  ? "ring-2 ring-violet-500 ring-offset-2 ring-offset-zinc-900"
                  : "hover:ring-2 hover:ring-violet-400/70 hover:ring-offset-2 hover:ring-offset-zinc-900",
              )}
            >
              <img src={faceUrl(a.face)} className="size-full object-cover" draggable={false} loading="lazy" />
              {active && (
                <span className="absolute right-1.5 top-1.5 flex size-5 items-center justify-center rounded-full bg-violet-600 text-white shadow">
                  <Check className="size-3" strokeWidth={2.5} />
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="mt-4 flex items-center justify-between gap-2">
        <Button variant="ghost" onClick={() => pick(null)} title="Let Cinedex pick the sharpest face automatically">
          <RotateCcw className="size-3.5" /> Reset to automatic
        </Button>
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </Modal>
  );
}

function Stat({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-xl font-semibold text-zinc-50">{value}</span>
      <span className="text-xs text-zinc-400">{label}</span>
    </div>
  );
}

function SideCard({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="surface-card rounded-2xl border border-zinc-800/90 bg-zinc-900/60 p-[18px]">
      <h2 className="mb-3 text-sm font-semibold text-zinc-50">{title}</h2>
      {children}
    </section>
  );
}

const heroButton = "flex items-center gap-1.5 rounded-[10px] px-3.5 py-2 text-[13px]";

type Show = "all" | "unwatched" | "watched";
type Sort = "screen" | "newest" | "longest" | "name";
const SORTS: [Sort, string][] = [
  ["newest", "Newest"],
  ["screen", "Most screen time"],
  ["longest", "Longest"],
  ["name", "Name"],
];

/** Started but not finished: worth picking up again. */
const inProgress = (a: Appearance) => {
  const p = progressOf(a.video);
  return !a.video.isWatched && p != null && p > 0.02 && p < 0.9;
};

export function PersonPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const clearSelection = useUi((s) => s.clearSelection);
  const selectionSize = useUi((s) => s.selection.size);
  const addToWatchlist = useAddToWatchlist();
  const { data: person, isLoading } = useQuery({ queryKey: ["people", "one", id], queryFn: () => api.getPerson(id) });
  const { data: appearances = [], isLoading: loadingVideos } = useQuery({
    queryKey: ["people", "appearances", id],
    queryFn: () => api.personAppearances(id),
  });
  const { data: companions = [] } = useQuery({ queryKey: ["people", "companions", id], queryFn: () => api.personCompanions(id) });
  const [dialog, setDialog] = useState<"rename" | "merge" | "cover" | null>(null);
  const [tagPicker, setTagPicker] = useState<{ x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [faceMenu, setFaceMenu] = useState<{ x: number; y: number; a: Appearance } | null>(null);
  const toast = useUi((s) => s.toast);
  const removeProfileTag = (tagId: number) =>
    api
      .removePersonTags([id], [tagId])
      .then(() => {
        qc.invalidateQueries({ queryKey: ["people"] });
        qc.invalidateQueries({ queryKey: ["tags"] });
      }, toastError);
  const setCover = (face: string) =>
    api
      .setPersonCover(id, face)
      .then(() => {
        qc.invalidateQueries({ queryKey: ["people"] });
        toast("Updated face thumbnail");
      }, toastError);
  const [show, setShow] = useState<Show>("all");
  const [availableOnly, setAvailableOnlyState] = useState<boolean>(() => {
    try {
      return localStorage.getItem("personAvailableOnly") === "1";
    } catch {
      return false;
    }
  });
  const setAvailableOnly = (next: boolean) => {
    setAvailableOnlyState(next);
    try {
      localStorage.setItem("personAvailableOnly", next ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  };
  const [sort, setSort] = useState<Sort>("newest");
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Close the floating details drawer when switching people, selecting a video, or pressing Esc.
  useEffect(() => setDetailsOpen(false), [id]);
  useEffect(() => {
    if (selectionSize > 0) setDetailsOpen(false);
  }, [selectionSize]);
  useEffect(() => {
    if (!detailsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDetailsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailsOpen]);

  const appearanceOf = new Map(appearances.map((a) => [`a${a.id}`, a.id]));
  const notThem = async (item: CardItem) => {
    const appearance = appearanceOf.get(item.key);
    if (appearance == null) return;
    try {
      await api.splitAppearance(appearance);
      clearSelection();
      await qc.invalidateQueries({ queryKey: ["people"] });
    } catch (e) {
      toastError(e);
    }
  };
  const extraMenu = (item: CardItem) => [{ label: "Not this person", icon: <UserMinus className="size-3.5" />, onClick: () => notThem(item) }];

  if (!isLoading && !person) {
    return (
      <div className="pt-5">
        <EmptyState icon={<Users className="size-10" />} title="This person isn't here any more">
          They may have been merged into someone else.
        </EmptyState>
      </div>
    );
  }

  // Everything below comes from their videos.
  const watched = appearances.filter((a) => a.video.isWatched);
  const unwatched = appearances.filter((a) => !a.video.isWatched);
  const offlineCount = appearances.filter((a) => !a.video.online).length;
  const visibleAppearances = availableOnly ? appearances.filter((a) => a.video.online) : appearances;
  const visibleWatched = visibleAppearances.filter((a) => a.video.isWatched);
  const visibleUnwatched = visibleAppearances.filter((a) => !a.video.isWatched);
  const totalSeconds = appearances.reduce((s, a) => s + (a.video.durationS ?? 0), 0);
  const drives = [...new Set(appearances.flatMap((a) => (a.video.path ? [a.video.path.slice(0, 2).toUpperCase()] : [])))].sort();
  const lastWatched = appearances.map((a) => a.video.lastWatchedAt).filter((t): t is string => !!t).sort().pop();
  const resume = visibleAppearances.filter(inProgress);
  const labels = [...appearances.flatMap((a) => a.video.tags).reduce((m, t) => m.set(t.id, { tag: t, n: (m.get(t.id)?.n ?? 0) + 1 }), new Map<number, { tag: Tag; n: number }>()).values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 8);

  const sorted = [...(show === "watched" ? visibleWatched : show === "unwatched" ? visibleUnwatched : visibleAppearances)].sort((a, b) => {
    if (sort === "newest") return (b.video.created ?? b.video.mtime ?? 0) - (a.video.created ?? a.video.mtime ?? 0);
    if (sort === "longest") return (b.video.durationS ?? 0) - (a.video.durationS ?? 0);
    if (sort === "name") return a.video.filename.localeCompare(b.video.filename);
    return b.faces - a.faces;
  });
  // Unwatched, most screen time first; play starts where they appear (or normally if tagged by hand).
  const playable = (list: Appearance[]) => list.filter((a) => a.video.online);
  const playNext = () => {
    const next = playable(unwatched).sort((a, b) => b.faces - a.faces)[0] ?? playable(appearances)[0];
    if (next) playItem(fromLibrary(next.video), next.atS > 0 ? { startS: next.atS } : {});
  };
  const shuffle = () => {
    const pool = playable(unwatched).length ? playable(unwatched) : playable(appearances);
    const pick = pool[Math.floor(Math.random() * pool.length)];
    if (pick) playItem(fromLibrary(pick.video), pick.atS > 0 ? { startS: pick.atS } : {});
  };
  const name = person ? personName(person) : "…";
  const faceClips = appearances.filter((a) => a.face);

  return (
    <div>
      <section
        aria-label="Person"
        className="surface-card relative mb-7 mt-5 overflow-hidden rounded-[20px] border border-zinc-800/90"
        style={{ background: "radial-gradient(120% 140% at 0% 0%, var(--color-violet-950) 0%, #18181b 45%, #111113 100%)" }}
      >
        <button
          onClick={() => {
            const { tabs, activeId } = useTabs.getState();
            const tab = tabs.find((t) => t.id === activeId);
            const prev = tab && tab.index > 0 ? tab.entries[tab.index - 1] : null;
            if (prev && parsePath(prev.url).pathname === "/people") navigate(-1);
            else navigate("/people");
          }}
          aria-label="All people"
          title="All people"
          className="absolute left-4 top-4 rounded-lg bg-black/35 p-1.5 text-zinc-300 hover:bg-black/55 hover:text-zinc-50"
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="flex flex-wrap items-center gap-8 p-8">
          {person ? (
            faceClips.length > 1 ? (
              <button
                type="button"
                onClick={() => setDialog("cover")}
                title="Change face thumbnail"
                className="group relative size-[168px] shrink-0 rounded-full ring-2 ring-violet-500 ring-offset-4 ring-offset-zinc-900 focus:outline-none"
              >
                <PersonAvatar face={person.cover} name={person.name} className="size-full text-4xl" />
                <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-full bg-black/55 text-xs font-medium text-white opacity-0 transition group-hover:opacity-100 group-focus-visible:opacity-100">
                  <Camera className="size-5" />
                  Change face
                </span>
              </button>
            ) : (
              <PersonAvatar
                face={person.cover}
                name={person.name}
                className="size-[168px] shrink-0 text-4xl ring-2 ring-violet-500 ring-offset-4 ring-offset-zinc-900"
              />
            )
          ) : (
            <Skeleton className="size-[168px] shrink-0 rounded-full" />
          )}
          <div className="flex min-w-[320px] flex-1 flex-col gap-3.5">
            <div>
              <div className="text-xs font-semibold uppercase tracking-[0.08em] text-violet-300">{person?.hidden ? "Person · hidden" : "Person"}</div>
              {person ? (
                <h1 className={clsx("mt-1 text-4xl font-bold tracking-tight", person.name ? "text-zinc-50" : "text-zinc-300")}>{name}</h1>
              ) : (
                <Skeleton className="mt-2 h-9 w-56 rounded-lg" />
              )}
              {person && (
                <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                  {person.tags.map((t) => (
                    <span
                      key={t.id}
                      className="group/tag inline-flex max-w-full items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1 text-xs font-medium"
                      style={{ borderColor: `${t.color}66`, backgroundColor: `${t.color}22`, color: t.color }}
                    >
                      <button
                        type="button"
                        onClick={() => navigate(`/people?label=${t.id}`)}
                        title={`Filter People by "${t.name}"`}
                        className="min-h-0 min-w-0 truncate hover:underline"
                      >
                        {t.name}
                      </button>
                      <button
                        type="button"
                        onClick={() => removeProfileTag(t.id)}
                        title={`Remove "${t.name}"`}
                        aria-label={`Remove ${t.name}`}
                        className="flex size-4 min-h-0 min-w-0 shrink-0 items-center justify-center rounded-full opacity-70 transition hover:bg-black/25 hover:opacity-100"
                      >
                        <X className="size-2.5" />
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setTagPicker({ x: r.left, y: r.bottom + 6 });
                    }}
                    className="inline-flex items-center gap-1 rounded-full border border-dashed border-zinc-700 px-2.5 py-0.5 text-xs text-zinc-400 transition-colors hover:border-zinc-500 hover:text-zinc-200"
                  >
                    <Plus className="size-3" />
                    {person.tags.length ? "Edit labels" : "Add label"}
                  </button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-8">
              <Stat value={appearances.length || person?.videos || "…"} label={appearances.length === 1 ? "video" : "videos"} />
              <Stat value={`${watched.length} of ${appearances.length}`} label="watched" />
              <Stat value={totalSeconds ? formatTotalDuration(totalSeconds) : "–"} label="total length" />
              <Stat value={person?.faces ?? "…"} label="faces found" />
              {drives.length > 0 && <Stat value={drives.join(" · ")} label={drives.length === 1 ? "on drive" : "on drives"} />}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={playNext}
                disabled={!playable(appearances).length}
                className={clsx(heroButton, "bg-violet-600 font-semibold text-white hover:bg-violet-500 disabled:opacity-40")}
                title="Their unwatched video with the most screen time, from where they appear"
              >
                <Play className="size-3.5 fill-current" /> {unwatched.length ? "Play next unwatched" : "Play"}
              </button>
              <button onClick={shuffle} disabled={!playable(appearances).length} className={clsx(heroButton, "bg-zinc-800 text-zinc-100 hover:bg-zinc-700 disabled:opacity-40")}>
                <Shuffle className="size-3.5" /> Shuffle
              </button>
              <button
                onClick={() => addToWatchlist({ videos: unwatched.map((a) => fromLibrary(a.video)) })}
                disabled={!unwatched.length}
                className={clsx(heroButton, "bg-zinc-800 text-zinc-100 hover:bg-zinc-700 disabled:opacity-40")}
              >
                <ListPlus className="size-3.5" /> Add unwatched to watchlist
              </button>
              <span className="flex-1" />
              {person && (
                <>
                  <button onClick={() => setDialog("rename")} className={clsx(heroButton, "bg-zinc-800 text-zinc-100 hover:bg-zinc-700")}>
                    <Pencil className="size-3.5" /> {person.name ? "Rename" : "Name"}
                  </button>
                  <button
                    onClick={() => setDialog("merge")}
                    className={clsx(heroButton, "bg-zinc-800 text-zinc-100 hover:bg-zinc-700")}
                    title="Fold in people who are really this person"
                  >
                    <Merge className="size-3.5" /> Merge…
                  </button>
                  <button
                    onClick={(e) => {
                      const r = e.currentTarget.getBoundingClientRect();
                      setMenu({ x: r.right - 200, y: r.bottom + 4 });
                    }}
                    aria-label="More"
                    className="rounded-[10px] bg-zinc-800 px-2.5 py-2 text-zinc-100 hover:bg-zinc-700"
                  >
                    <MoreHorizontal className="size-4" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
        {faceClips.length > 1 && (
          <div className="flex gap-2.5 overflow-x-auto px-8 pb-6 pt-1">
            {faceClips.map((a) => {
              const isCover = person?.cover === a.face;
              return (
                <div key={a.id} className="group/clip relative shrink-0">
                  <button
                    onClick={() => a.video.online && playItem(fromLibrary(a.video), { startS: a.atS })}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setFaceMenu({ x: e.clientX, y: e.clientY, a });
                    }}
                    title={`${a.video.filename}\nClick to play from here · Right-click or use corner icon to set as face thumbnail`}
                    className={clsx(
                      "block rounded-xl outline-2 outline-offset-2 transition",
                      isCover ? "outline-violet-500" : "outline-transparent hover:outline-violet-400",
                    )}
                  >
                    <img src={faceUrl(a.face)} className="size-[72px] rounded-xl object-cover" draggable={false} loading="lazy" decoding="async" />
                  </button>
                  {isCover ? (
                    <span
                      title="Current face thumbnail"
                      className="pointer-events-none absolute right-1 top-1 flex size-5 items-center justify-center rounded-full bg-violet-600 text-white shadow"
                    >
                      <Check className="size-3" strokeWidth={2.5} />
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCover(a.face);
                      }}
                      title="Use as face thumbnail"
                      aria-label="Use as face thumbnail"
                      className="absolute right-1 top-1 flex size-6 items-center justify-center rounded-full bg-zinc-950/85 text-zinc-200 opacity-0 shadow ring-1 ring-zinc-700 transition hover:bg-violet-600 hover:text-white hover:ring-violet-500 group-hover/clip:opacity-100 focus-visible:opacity-100"
                    >
                      <Camera className="size-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {loadingVideos && (
        <div aria-busy="true" aria-label="Loading videos">
          <div className="mb-3.5 flex items-center gap-3">
            <Skeleton className="h-6 w-20" />
            <Skeleton className="h-8 w-56 rounded-[10px]" />
          </div>
          <VideoGridSkeleton layout="grid" count={8} />
        </div>
      )}

      {!loadingVideos && (
        <div>
          {resume.length > 0 && (
            <section className="mb-8">
              <div className="mb-3 flex items-baseline gap-2.5">
                <h2 className="text-[17px] font-semibold text-zinc-50">Continue watching</h2>
                <span className="text-[13px] text-zinc-400">{resume.length} in progress</span>
              </div>
              {/* These pick up where you left off, not where they appear. */}
              <VideoGrid layout="grid" showLocation items={resume.map((a) => ({ ...fromLibrary(a.video), key: `r${a.id}` }))} />
            </section>
          )}

          <section>
            <div className="mb-3.5 flex flex-wrap items-center gap-3">
              <h2 className="text-[17px] font-semibold text-zinc-50">Videos</h2>
              <div role="tablist" className="flex gap-1 rounded-[10px] border border-zinc-800 bg-zinc-900/60 p-[3px]">
                {(
                  [
                    ["all", "All", visibleAppearances.length],
                    ["unwatched", "Not watched", visibleUnwatched.length],
                    ["watched", "Watched", visibleWatched.length],
                  ] as const
                ).map(([v, label, n]) => (
                  <button
                    key={v}
                    role="tab"
                    aria-selected={show === v}
                    onClick={() => setShow(v)}
                    className={clsx(
                      "rounded-[7px] px-3 py-1 text-[13px] transition-colors",
                      show === v ? "bg-zinc-800 text-zinc-50 shadow-xs" : "text-zinc-400 hover:text-zinc-200",
                    )}
                  >
                    {label} <span className="text-subtle">{n}</span>
                  </button>
                ))}
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={availableOnly}
                onClick={() => setAvailableOnly(!availableOnly)}
                title={
                  availableOnly
                    ? offlineCount > 0
                      ? `Showing available videos only (${offlineCount} unavailable hidden)`
                      : "Showing available videos only"
                    : offlineCount > 0
                      ? `Hide ${offlineCount} unavailable video${offlineCount === 1 ? "" : "s"} (disconnected drive or missing file)`
                      : "Only show videos currently available on disk"
                }
                className={clsx(
                  "inline-flex items-center gap-2 rounded-[10px] border px-3 py-1.5 text-[13px] transition-colors",
                  availableOnly
                    ? "border-violet-500/50 bg-violet-500/15 text-violet-200 hover:bg-violet-500/20"
                    : "border-zinc-800 bg-zinc-900/60 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                )}
              >
                <span
                  aria-hidden="true"
                  className={clsx(
                    "relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors",
                    availableOnly ? "bg-violet-500" : "bg-zinc-700",
                  )}
                >
                  <span
                    className={clsx(
                      "size-3 rounded-full bg-white shadow-xs transition-transform",
                      availableOnly ? "translate-x-3.5" : "translate-x-0.5",
                    )}
                  />
                </span>
                <span>Available only</span>
                {offlineCount > 0 && availableOnly && (
                  <span className="text-xs text-violet-300/80">· {offlineCount} hidden</span>
                )}
              </button>
              <span className="flex-1" />
              <SelectMenu label="Sort" value={sort} options={SORTS} onChange={setSort} />
              <CardSizeSlider />
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  clearSelection();
                  setDetailsOpen(true);
                }}
                aria-expanded={detailsOpen}
                className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-800 bg-zinc-900/80 px-3 py-1.5 text-[13px] font-medium text-zinc-200 transition-colors hover:border-violet-500/50 hover:bg-zinc-800/80 hover:text-zinc-50"
                title="Open details: watched progress, often with, and labels"
              >
                <PanelRightOpen className="size-4 text-violet-400" />
                Details
              </button>
            </div>
            {!sorted.length && (
              <div className="py-12 text-center text-sm text-subtle">
                {availableOnly && offlineCount > 0 ? (
                  <>
                    No available videos here ({offlineCount} unavailable hidden).{" "}
                    <button
                      type="button"
                      onClick={() => setAvailableOnly(false)}
                      className="text-violet-300 hover:text-violet-200"
                    >
                      Show all videos
                    </button>
                  </>
                ) : (
                  "No videos here."
                )}
              </div>
            )}
            <VideoGrid layout="grid" showLocation items={sorted.map(fromAppearance)} extraMenu={extraMenu} />
            <p className="mt-4 text-xs text-subtle">
              Play starts where they appear. If a video isn't them, right-click it and choose <span className="text-zinc-300">Not this person</span>.
            </p>
          </section>

          {/* Floating slide-in Details drawer from the right, matching the left sidebar. */}
          <div
            onClick={() => setDetailsOpen(false)}
            className={clsx(
              "fixed inset-0 z-40 bg-black/35 transition-opacity duration-200",
              detailsOpen ? "opacity-100" : "pointer-events-none opacity-0",
            )}
          />
          <aside
            aria-label="Person details"
            aria-hidden={!detailsOpen}
            {...(detailsOpen ? { "data-overlay": "" } : { inert: "" })}
            onClick={(e) => e.stopPropagation()}
            className={clsx(
              "surface-overlay fixed bottom-3 top-[100px] z-50 flex w-[336px] flex-col overflow-hidden rounded-2xl border border-zinc-700/80 bg-zinc-900/95 transition-[right] duration-200 ease-out",
              detailsOpen && "backdrop-blur-xl",
            )}
            style={{ right: detailsOpen ? 12 : -368 }}
          >
            <div className="flex shrink-0 items-center justify-between border-b border-zinc-800/80 px-5 py-3.5">
              <div className="flex min-w-0 items-center gap-2.5">
                {person && <PersonAvatar face={person.cover} name={person.name} className="size-7 shrink-0 text-xs" />}
                <div className="min-w-0">
                  <div className="text-xs font-semibold uppercase tracking-wider text-subtle">Details</div>
                  <div className="truncate text-sm font-medium text-zinc-100">{name}</div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setDetailsOpen(false)}
                aria-label="Close details"
                title="Close (Esc)"
                className="rounded-lg p-1.5 text-subtle transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="size-4" />
              </button>
            </div>
            <div className="flex flex-1 flex-col gap-4 overflow-y-auto p-4">
              <SideCard title="Watched">
                <div className="-mt-1.5 mb-2.5 flex items-baseline justify-between gap-2 text-xs text-zinc-400">
                  <span>
                    {watched.length} of {appearances.length} videos
                  </span>
                  {lastWatched && <span className="text-subtle">last {relativeTime(lastWatched)}</span>}
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-zinc-800">
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-violet-600 to-violet-400 transition-[width] duration-300"
                    style={{ width: `${appearances.length ? (watched.length / appearances.length) * 100 : 0}%` }}
                  />
                </div>
              </SideCard>

              {companions.length > 0 && (
                <SideCard title="Often with">
                  <div className="flex flex-col gap-2">
                    {companions.map(({ person: p, together }) => (
                      <Link
                        key={p.id}
                        to={`/people/${p.id}`}
                        className="group/comp flex items-center gap-2.5 rounded-full border border-zinc-800/90 bg-zinc-950/60 py-1.5 pl-1.5 pr-3.5 transition-colors hover:border-violet-500/50 hover:bg-zinc-800/70"
                      >
                        <PersonAvatar
                          face={p.cover}
                          name={p.name}
                          className="size-10 shrink-0 text-xs ring-1 ring-white/10 transition group-hover/comp:ring-violet-400/60"
                        />
                        <span className="flex min-w-0 flex-col">
                          <span className={clsx("truncate text-[13px] font-medium", p.name ? "text-zinc-100" : "text-zinc-400")}>
                            {personName(p)}
                          </span>
                          <span className="text-xs text-subtle">
                            {together} video{together === 1 ? "" : "s"} together
                          </span>
                        </span>
                      </Link>
                    ))}
                  </div>
                </SideCard>
              )}

              {person && (
                <SideCard title="Profile labels">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {person.tags.map((t) => (
                      <Link
                        key={t.id}
                        to={`/people?label=${t.id}`}
                        className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition hover:brightness-125"
                        style={{ borderColor: `${t.color}66`, backgroundColor: `${t.color}22`, color: t.color }}
                      >
                        {t.name}
                      </Link>
                    ))}
                    <button
                      type="button"
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        setTagPicker({ x: r.left - 120, y: r.bottom + 6 });
                      }}
                      className="rounded-full border border-dashed border-zinc-700 px-2.5 py-0.5 text-xs text-zinc-400 transition-colors hover:border-zinc-500 hover:text-zinc-200"
                    >
                      {person.tags.length ? "Edit" : "+ Add"}
                    </button>
                  </div>
                </SideCard>
              )}

              {labels.length > 0 && (
                <SideCard title="Labels on their videos">
                  <div className="flex flex-wrap gap-1.5">
                    {labels.map(({ tag, n }) => (
                      <Link
                        key={tag.id}
                        to={`/labels/${tag.id}`}
                        className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700/80 bg-zinc-950/50 px-2.5 py-0.5 text-xs text-zinc-200 transition-colors hover:border-zinc-500 hover:bg-zinc-800/80"
                      >
                        <span className="size-2 rounded-full" style={{ backgroundColor: tag.color }} />
                        {tag.name} <span className="text-subtle">{n}</span>
                      </Link>
                    ))}
                  </div>
                </SideCard>
              )}
            </div>
          </aside>
        </div>
      )}

      {menu && person && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: "Edit labels…",
              icon: <Tags className="size-3.5" />,
              onClick: () => setTagPicker({ x: menu.x, y: menu.y }),
            },
            ...(faceClips.length > 1
              ? [
                  {
                    label: "Choose face thumbnail…",
                    icon: <Camera className="size-3.5" />,
                    onClick: () => setDialog("cover"),
                  },
                ]
              : []),
            {
              label: person.hidden ? "Unhide" : "Hide from People",
              icon: person.hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />,
              onClick: () => api.hidePerson(id, !person.hidden).then(() => qc.invalidateQueries({ queryKey: ["people"] }), toastError),
            },
          ]}
        />
      )}
      {faceMenu && (
        <ContextMenu
          x={faceMenu.x}
          y={faceMenu.y}
          onClose={() => setFaceMenu(null)}
          items={[
            {
              label: "Use as face thumbnail",
              icon: <Camera className="size-3.5" />,
              disabled: person?.cover === faceMenu.a.face,
              onClick: () => setCover(faceMenu.a.face),
            },
            {
              label: "Play video from here",
              icon: <Play className="size-3.5" />,
              disabled: !faceMenu.a.video.online,
              onClick: () => playItem(fromLibrary(faceMenu.a.video), { startS: faceMenu.a.atS }),
            },
          ]}
        />
      )}
      {tagPicker && person && (
        <PersonTagPicker person={person} x={tagPicker.x} y={tagPicker.y} onClose={() => setTagPicker(null)} />
      )}
      {dialog === "rename" && person && <RenameDialog id={id} name={person.name} onClose={() => setDialog(null)} />}
      {dialog === "cover" && person && (
        <CoverDialog id={id} current={person.cover} faces={faceClips} onClose={() => setDialog(null)} />
      )}
      {dialog === "merge" && person && (
        <MergePeopleDialog
          person={person}
          onClose={() => setDialog(null)}
          // An unnamed person merged with a named one lives on under the named one.
          onMerged={(into) => into !== id && navigate(`/people/${into}`, { replace: true })}
        />
      )}
    </div>
  );
}
