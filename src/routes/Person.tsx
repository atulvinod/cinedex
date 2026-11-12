import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowLeft, Eye, EyeOff, ListPlus, Merge, MoreHorizontal, PanelRightClose, PanelRightOpen, Pencil, Play, Shuffle, UserMinus, Users } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import type { Appearance, CardItem, Tag } from "../api/types";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { MergePeopleDialog } from "../components/MergePeopleDialog";
import { PersonAvatar } from "../components/PersonPicker";
import { Skeleton, VideoGridSkeleton } from "../components/Skeleton";
import { Button, ContextMenu, EmptyState, Modal } from "../components/ui";
import { playItem, VideoGrid } from "../components/VideoGrid";
import { faceUrl, fromAppearance, personName } from "../lib/faces";
import { formatTotalDuration, fromLibrary, progressOf, relativeTime } from "../lib/format";
import { useAddToWatchlist } from "../lib/watchlist";
import { toastError, useUi } from "../store";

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
    <section className="rounded-2xl border border-zinc-800 bg-zinc-900/60 p-[18px]">
      <h2 className="mb-3 text-sm font-semibold text-zinc-50">{title}</h2>
      {children}
    </section>
  );
}

const heroButton = "flex items-center gap-1.5 rounded-[10px] px-3.5 py-2 text-[13px]";

type Show = "all" | "unwatched" | "watched";
type Sort = "screen" | "newest" | "longest" | "name";
const SORTS: [Sort, string][] = [
  ["screen", "Most screen time"],
  ["newest", "Newest"],
  ["longest", "Longest"],
  ["name", "Name"],
];

/** Whether the side column (Watched, Often with, Labels) shows; remembered on this PC. */
function readSidePanel(): boolean {
  try {
    return localStorage.getItem("personSidePanel") !== "hidden";
  } catch {
    return true;
  }
}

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
  const addToWatchlist = useAddToWatchlist();
  const { data: person, isLoading } = useQuery({ queryKey: ["people", "one", id], queryFn: () => api.getPerson(id) });
  const { data: appearances = [], isLoading: loadingVideos } = useQuery({
    queryKey: ["people", "appearances", id],
    queryFn: () => api.personAppearances(id),
  });
  const { data: companions = [] } = useQuery({ queryKey: ["people", "companions", id], queryFn: () => api.personCompanions(id) });
  const [dialog, setDialog] = useState<"rename" | "merge" | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [show, setShow] = useState<Show>("all");
  const [sort, setSort] = useState<Sort>("screen");
  const [sidePanel, setSidePanelState] = useState(readSidePanel);
  const setSidePanel = (shown: boolean) => {
    setSidePanelState(shown);
    try {
      localStorage.setItem("personSidePanel", shown ? "shown" : "hidden");
    } catch {
      /* storage unavailable */
    }
  };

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
  const totalSeconds = appearances.reduce((s, a) => s + (a.video.durationS ?? 0), 0);
  const drives = [...new Set(appearances.flatMap((a) => (a.video.path ? [a.video.path.slice(0, 2).toUpperCase()] : [])))].sort();
  const lastWatched = appearances.map((a) => a.video.lastWatchedAt).filter((t): t is string => !!t).sort().pop();
  const resume = appearances.filter(inProgress);
  const labels = [...appearances.flatMap((a) => a.video.tags).reduce((m, t) => m.set(t.id, { tag: t, n: (m.get(t.id)?.n ?? 0) + 1 }), new Map<number, { tag: Tag; n: number }>()).values()]
    .sort((a, b) => b.n - a.n)
    .slice(0, 8);

  const sorted = [...(show === "watched" ? watched : show === "unwatched" ? unwatched : appearances)].sort((a, b) => {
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
        className="relative mb-7 mt-5 overflow-hidden rounded-[20px] border border-zinc-800"
        style={{ background: "radial-gradient(120% 140% at 0% 0%, #2e1065 0%, #18181b 45%, #111113 100%)" }}
      >
        <button
          onClick={() => navigate("/people")}
          aria-label="All people"
          title="All people"
          className="absolute left-4 top-4 rounded-lg bg-black/35 p-1.5 text-zinc-300 hover:bg-black/55 hover:text-zinc-50"
        >
          <ArrowLeft className="size-4" />
        </button>
        <div className="flex flex-wrap items-center gap-8 p-8">
          {person ? (
            <PersonAvatar
              face={person.cover}
              name={person.name}
              className="size-[168px] shrink-0 text-4xl ring-2 ring-violet-500 ring-offset-4 ring-offset-zinc-900"
            />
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
          <div className="flex gap-2 overflow-hidden px-8 pb-6">
            {faceClips.slice(0, 12).map((a) => (
              <button
                key={a.id}
                onClick={() => a.video.online && playItem(fromLibrary(a.video), { startS: a.atS })}
                title={`${a.video.filename}\nClick to play from here`}
                className="shrink-0 rounded-xl outline-2 outline-offset-2 outline-transparent hover:outline-violet-400"
              >
                <img src={faceUrl(a.face)} className="size-[72px] rounded-xl object-cover" draggable={false} loading="lazy" />
              </button>
            ))}
          </div>
        )}
      </section>

      {loadingVideos && (
        <div aria-busy="true" aria-label="Loading videos" className="flex items-start gap-6">
          <div className="min-w-0 flex-1">
            <div className="mb-3.5 flex items-center gap-3">
              <Skeleton className="h-6 w-20" />
              <Skeleton className="h-8 w-56 rounded-[10px]" />
            </div>
            <VideoGridSkeleton layout="grid" count={8} />
          </div>
          {sidePanel && (
            <aside className="flex w-[320px] shrink-0 flex-col gap-3.5">
              <Skeleton className="h-6 w-20" />
              {[0, 1, 2].map((i) => (
                <div key={i} className="rounded-xl border border-zinc-800/90 bg-zinc-900/50 p-4">
                  <Skeleton className="mb-3 h-3 w-28" />
                  <Skeleton className="h-16 w-full rounded-lg" />
                </div>
              ))}
            </aside>
          )}
        </div>
      )}

      {!loadingVideos && (
        <div className="flex items-start gap-6">
          <div className="min-w-0 flex-1">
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
                      ["all", "All", appearances.length],
                      ["unwatched", "Not watched", unwatched.length],
                      ["watched", "Watched", watched.length],
                    ] as const
                  ).map(([v, label, n]) => (
                    <button
                      key={v}
                      role="tab"
                      aria-selected={show === v}
                      onClick={() => setShow(v)}
                      className={clsx("rounded-[7px] px-3 py-1 text-[13px]", show === v ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200")}
                    >
                      {label} <span className="text-subtle">{n}</span>
                    </button>
                  ))}
                </div>
                <span className="flex-1" />
                <label className="flex items-center gap-2 text-[13px] text-zinc-400">
                  Sort
                  <select
                    value={sort}
                    onChange={(e) => setSort(e.target.value as Sort)}
                    className="rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1 text-[13px] text-zinc-100 outline-none focus:border-violet-500"
                  >
                    {SORTS.map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <CardSizeSlider />
              </div>
              {!sorted.length && <div className="py-12 text-center text-sm text-subtle">No videos here.</div>}
              <VideoGrid layout="grid" showLocation items={sorted.map(fromAppearance)} extraMenu={extraMenu} />
              <p className="mt-4 text-xs text-subtle">
                Play starts where they appear. If a video isn't them, right-click it and choose <span className="text-zinc-300">Not this person</span>.
              </p>
            </section>
          </div>

          {/* The panel slides out to a slim rail; its width animates, so the videos widen smoothly. */}
          <div
            className={clsx(
              "relative shrink-0 self-stretch overflow-hidden transition-[width] duration-300 ease-out",
              sidePanel ? "w-[300px]" : "w-10",
            )}
          >
            <button
              onClick={() => setSidePanel(true)}
              tabIndex={sidePanel ? -1 : 0}
              aria-label="Show details: watched, often with, labels"
              title="Show details"
              className={clsx(
                "absolute left-0 top-0 flex w-10 flex-col items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-900/60 py-3 text-zinc-400 transition-opacity duration-300 hover:border-zinc-600 hover:text-zinc-100",
                sidePanel ? "pointer-events-none opacity-0" : "opacity-100",
              )}
            >
              <PanelRightOpen className="size-4" />
              <span className="text-xs [writing-mode:vertical-rl]">Details</span>
            </button>
            <aside
              aria-hidden={!sidePanel}
              className={clsx(
                "flex w-[300px] flex-col gap-5 transition-[transform,opacity] duration-300 ease-out",
                sidePanel ? "translate-x-0 opacity-100" : "pointer-events-none translate-x-10 opacity-0",
              )}
            >
              <div className="-mb-2 flex items-center justify-between pl-1">
                <span className="text-xs font-semibold uppercase tracking-wider text-subtle">Details</span>
                <button
                  onClick={() => setSidePanel(false)}
                  tabIndex={sidePanel ? 0 : -1}
                  aria-label="Hide details"
                  title="Hide details"
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <PanelRightClose className="size-4" />
                </button>
              </div>
              <SideCard title="Watched">
                <div className="-mt-2 mb-2.5 text-xs text-zinc-400">
                  {watched.length} of {appearances.length} videos{lastWatched ? ` · last ${relativeTime(lastWatched)}` : ""}
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-zinc-800">
                  <div className="h-full bg-violet-500" style={{ width: `${appearances.length ? (watched.length / appearances.length) * 100 : 0}%` }} />
                </div>
              </SideCard>

              {companions.length > 0 && (
                <SideCard title="Often with">
                  <div className="flex flex-col gap-2">
                    {companions.map(({ person: p, together }) => (
                      <Link
                        key={p.id}
                        to={`/people/${p.id}`}
                        className="flex items-center gap-2.5 rounded-full border border-zinc-800 bg-zinc-950/60 py-1.5 pl-1.5 pr-3.5 hover:border-zinc-600"
                      >
                        <PersonAvatar face={p.cover} name={p.name} className="size-10 shrink-0 text-xs" />
                        <span className="flex min-w-0 flex-col">
                          <span className={clsx("truncate text-[13px]", p.name ? "text-zinc-100" : "text-zinc-400")}>{personName(p)}</span>
                          <span className="text-xs text-zinc-400">
                            {together} video{together === 1 ? "" : "s"} together
                          </span>
                        </span>
                      </Link>
                    ))}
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
                        className="inline-flex items-center gap-1.5 rounded-full border border-zinc-700 px-2.5 py-0.5 text-xs text-zinc-200 hover:border-zinc-500"
                      >
                        <span className="size-2 rounded-full" style={{ backgroundColor: tag.color }} />
                        {tag.name} <span className="text-subtle">{n}</span>
                      </Link>
                    ))}
                  </div>
                </SideCard>
              )}
            </aside>
          </div>
        </div>
      )}

      {menu && person && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: person.hidden ? "Unhide" : "Hide from People",
              icon: person.hidden ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />,
              onClick: () => api.hidePerson(id, !person.hidden).then(() => qc.invalidateQueries({ queryKey: ["people"] }), toastError),
            },
          ]}
        />
      )}
      {dialog === "rename" && person && <RenameDialog id={id} name={person.name} onClose={() => setDialog(null)} />}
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
