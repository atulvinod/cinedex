import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Cpu, Download, ExternalLink, EyeOff, Pause, Play, Square, Users, Zap } from "lucide-react";
import { memo, useCallback, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import type { FacesStatus, Person } from "../api/types";
import { NamedPeople } from "../components/NamedPeople";
import { PersonAvatar } from "../components/PersonPicker";
import { FaceGridSkeleton, PersonCardsSkeleton } from "../components/Skeleton";
import { WhoQueue } from "../components/WhoQueue";
import { QuickFilter, matchesFilter } from "../components/QuickFilter";
import { Button, ContextMenu, EmptyState } from "../components/ui";
import { personName, useFacesStatus } from "../lib/faces";
import { formatSize } from "../lib/format";
import { idleIndexReason, timeLeft } from "../lib/visual";
import { toastError, useUi } from "../store";
import { useTabs } from "../tabs";

/** Downloading the models, then indexing progress with pause/resume. */
function FacesPanel({ s }: { s: FacesStatus }) {
  if (s.model !== "ready") {
    const pct = s.downloadTotal ? (s.downloaded / s.downloadTotal) * 100 : 0;
    return (
      <div className="mb-6 rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-5">
        <div className="flex items-start gap-4">
          <Users className="mt-0.5 size-8 shrink-0 text-violet-400" strokeWidth={1.5} />
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-zinc-100">Find the people in your videos</h2>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-zinc-400">
              Cinedex looks for faces in 24 frames of every video and groups them by person, so you can name people and see every video
              they're in. It runs entirely on this PC with two AI models, a one-time download of {formatSize(s.downloadTotal || 191_000_000)}.
              Grouping isn't perfect: you can merge people it split up and take out videos it got wrong.
            </p>
            {s.model === "downloading" ? (
              <div className="mt-4 max-w-md">
                <div className="mb-1.5 flex justify-between text-xs text-zinc-400">
                  <span>Downloading the models…</span>
                  <span className="tabular-nums">
                    {formatSize(s.downloaded)} / {formatSize(s.downloadTotal)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                  <div className="h-full bg-violet-500 transition-[width]" style={{ width: `${pct}%` }} />
                </div>
                <button onClick={() => api.facesCancelDownload().catch(toastError)} className="mt-2 text-xs text-subtle hover:text-zinc-300">
                  Cancel
                </button>
              </div>
            ) : (
              <Button variant="primary" className="mt-4" onClick={() => api.facesDownloadModel().catch(toastError)}>
                <Download className="size-4" /> Download the models and start
              </Button>
            )}
            {s.error && <p className="mt-3 text-xs text-red-300">{s.error}</p>}
          </div>
        </div>
      </div>
    );
  }

  if (s.state === "stopped") return null;
  const left = s.total - s.indexed;
  if (left <= 0 && !s.working) return null;
  const pct = s.total ? (s.indexed / s.total) * 100 : 0;
  const eta = s.working ? timeLeft(left, s.secondsPerVideo) : null;
  const running = s.state === "running";
  return (
    <div className="mb-5 flex items-center gap-4 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-baseline justify-between gap-3 text-xs">
          <span className="truncate text-zinc-300" title={s.current ?? undefined}>
            {running ? (s.working ? <>Looking for faces in {s.current ?? "videos"}…</> : idleIndexReason(s)) : "Paused"}
          </span>
          <span className="shrink-0 tabular-nums text-subtle">
            {s.indexed.toLocaleString()} of {s.total.toLocaleString()} videos{eta ? ` · ${eta} left` : ""}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
          <div className="h-full bg-violet-500 transition-[width]" style={{ width: `${pct}%` }} />
        </div>
        {s.error && <div className="mt-1.5 truncate text-xs text-red-300">{s.error}</div>}
        {running && !s.working && s.missing > 0 && (
          <div className="mt-1.5 text-xs text-subtle">
            Files deleted or moved outside Cinedex stay in the library until removed.{" "}
            <Link to="/drives" className="text-violet-300 hover:text-violet-200">
              Clean up in Drives
            </Link>
          </div>
        )}
        {s.working && (
          <div className="mt-1.5 text-xs text-subtle">Closing the window keeps this going in the background; Cinedex stays in the tray until it's done.</div>
        )}
      </div>
      {s.gpu != null && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-subtle" title={s.gpu ? "Running on the graphics card" : "Running on the processor"}>
          {s.gpu ? <Zap className="size-3.5" /> : <Cpu className="size-3.5" />} {s.gpu ? "GPU" : "CPU"}
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1">
        <Button variant="ghost" onClick={() => (running ? api.facesPause() : api.facesStart()).catch(toastError)}>
          {running ? <Pause className="size-4" /> : <Play className="size-4" />} {running ? "Pause" : "Resume"}
        </Button>
        <Button variant="ghost" onClick={() => api.facesStop().catch(toastError)} title="Stop indexing and unload the AI models">
          <Square className="size-3.5" /> Stop
        </Button>
      </div>
    </div>
  );
}

/** A person as a round face with their name and how many videos they're in. */
/** Size of a face in the people grids, in px. */
const FACE = 136;

const PersonFace = memo(function PersonFace({ person, size = FACE }: { person: Person; size?: number }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <Link
        to={`/people/${person.id}`}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        className="cv-person-face group/face flex flex-col items-center gap-1.5 rounded-xl px-1 py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        title={personName(person)}
      >
        <PersonAvatar
          face={person.cover}
          name={person.name}
          style={{ width: size, height: size }}
          className="text-2xl outline outline-2 outline-offset-2 outline-transparent transition-[outline-color] group-hover/face:outline-violet-500/70"
        />
        <span className={clsx("max-w-full truncate text-sm", person.name ? "text-zinc-100" : "text-zinc-400")}>{personName(person)}</span>
        <span className="-mt-1 text-xs text-zinc-400">
          {person.videos} video{person.videos === 1 ? "" : "s"}
        </span>
      </Link>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            {
              label: "Open in new tab",
              icon: <ExternalLink className="size-3.5" />,
              onClick: () => useTabs.getState().openTab(`/people/${person.id}`, { afterActive: true }),
            },
          ]}
        />
      )}
    </>
  );
});

/** Unnamed people in at least this many videos are worth asking about. */
const ASK_FROM_VIDEOS = 3;
/** Someone in only one video, from fewer frames than this, is a passer-by and not listed. */
const MIN_FACES_ONCE = 3;
const PAGE = 120;

type Tab = "people" | "who" | "others" | "hidden";

/** Every grid of faces uses the same size, so the tabs look alike. */
const FACE_GRID = { gridTemplateColumns: `repeat(auto-fill, minmax(${FACE + 32}px, 1fr))` };

export function PeoplePage() {
  const { data: status } = useFacesStatus();
  const { data: people = [], isLoading } = useQuery({
    queryKey: ["people", status?.indexed],
    queryFn: api.listPeople,
    placeholderData: (prev) => prev,
  });
  const [search, setSearch] = useState("");
  // Other pages can open a tab directly, e.g. /people?tab=who.
  const [params] = useSearchParams();
  const asked = params.get("tab");
  const [tab, setTab] = useState<Tab>(asked === "who" || asked === "others" || asked === "hidden" ? asked : "people");
  const [othersShown, setOthersShown] = useState(PAGE);
  const navigate = useNavigate();
  const toast = useUi((s) => s.toast);

  const visible = useMemo(() => people.filter((p) => !p.hidden), [people]);
  const named = useMemo(() => visible.filter((p) => p.name), [visible]);
  const who = useMemo(() => visible.filter((p) => !p.name && p.videos >= ASK_FROM_VIDEOS), [visible]);
  const others = useMemo(
    () => visible.filter((p) => !p.name && p.videos < ASK_FROM_VIDEOS && (p.videos > 1 || p.faces >= MIN_FACES_ONCE)),
    [visible],
  );
  const hidden = useMemo(() => people.filter((p) => p.hidden), [people]);
  // Typing searches everyone but hidden people, whichever tab is open.
  const found = useMemo(() => (search ? visible.filter((p) => matchesFilter(personName(p), search)) : []), [search, visible]);
  const ready = status?.model === "ready" || people.length > 0;
  const tabs: [Tab, string, number | null][] = [
    ["people", "People", named.length],
    ["who", "Who's this?", who.length + others.length],
    ["others", "Everyone else", others.length],
    ["hidden", "Hidden", hidden.length],
  ];

  const grid = useCallback(
    (list: Person[]) => (
      <div className="grid gap-2" style={FACE_GRID}>
        {list.map((p) => (
          <PersonFace key={p.id} person={p} />
        ))}
      </div>
    ),
    [],
  );

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding like the folder view. */}
      <div className="sticky top-0 z-20 -mx-6 mb-6 flex flex-wrap items-center gap-4 border-b border-zinc-800/70 bg-zinc-950/95 px-6 py-2.5">
        <div className="shrink-0">
          <h1 className="text-lg font-semibold leading-tight text-zinc-50">People</h1>
          <div className="text-[13px] text-zinc-400">
            {!ready ? "Faces found in your videos" : `${named.length} named · ${who.length} waiting for a name`}
          </div>
        </div>
        {ready && (
          <div role="tablist" className="flex gap-1 rounded-[10px] border border-zinc-800 bg-zinc-900/60 p-[3px]">
            {tabs.map(([t, label, count]) => (
              <button
                key={t}
                role="tab"
                aria-selected={tab === t && !search}
                onClick={() => {
                  setTab(t);
                  setSearch("");
                }}
                className={clsx(
                  "rounded-[7px] px-3 py-1 text-[13px]",
                  tab === t && !search ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200",
                )}
              >
                {label}
                {count != null && <span className="ml-1.5 text-subtle">{count.toLocaleString()}</span>}
              </button>
            ))}
          </div>
        )}
        {ready && (
          <QuickFilter
            wide
            value={search}
            onChange={setSearch}
            onEnter={() => found[0] && navigate(`/people/${found[0].id}`)}
            placeholder="Find a person"
          />
        )}
        {status?.model === "ready" &&
          (status.state === "stopped" || (status.state === "paused" && status.total - status.indexed <= 0 && !status.working)) && (
            <Button
              variant="default"
              className="ml-auto"
              onClick={() => {
                const left = status.total - status.indexed;
                api
                  .facesStart()
                  .then(() => {
                    if (left <= 0) toast("Face indexing is on — all videos are already indexed");
                  })
                  .catch(toastError);
              }}
              title={
                status.total - status.indexed > 0
                  ? `Start face indexing (${(status.total - status.indexed).toLocaleString()} videos left)`
                  : "Start face indexing"
              }
            >
              <Play className="size-3.5" /> Start indexing
            </Button>
          )}
      </div>

      {status && <FacesPanel s={status} />}

      {ready && isLoading && !people.length && (tab === "people" && !search ? <PersonCardsSkeleton /> : <FaceGridSkeleton />)}

      {ready && !isLoading && search && (
        <>
          {!found.length && <EmptyState icon={<Users className="size-10" />} title={`No one called “${search}”`} />}
          {grid(found.slice(0, PAGE))}
        </>
      )}

      {ready && !search && tab === "people" && (
        <>
          {!isLoading && !named.length && (
            <EmptyState icon={<Users className="size-10" />} title="No one named yet">
              {who.length ? (
                <>
                  Cinedex has found {who.length} people in several videos.{" "}
                  <button onClick={() => setTab("who")} className="text-violet-300 hover:text-violet-200">
                    Name them under Who's this?
                  </button>
                </>
              ) : (
                "People show up as Cinedex finds the same face in several videos."
              )}
            </EmptyState>
          )}

          {named.length > 0 && <NamedPeople named={named} faceGrid={grid} />}

        </>
      )}

      {/* People seen in only a video or two come last: worth merging, but less likely to matter. */}
      {ready && !search && tab === "who" && <WhoQueue people={[...who, ...others]} named={named} frequentFrom={ASK_FROM_VIDEOS} />}

      {ready && !search && tab === "others" && (
        <>
          <p className="mb-4 text-[13px] text-zinc-400">
            Seen in only one or two videos: mostly passers-by. They also come last in Who's this?, after everyone seen more often.
          </p>
          {!others.length && <EmptyState icon={<Users className="size-10" />} title="No one here" />}
          {grid(others.slice(0, othersShown))}
          {others.length > othersShown && (
            <div className="mt-5 flex justify-center">
              <Button onClick={() => setOthersShown((n) => n + PAGE)}>Show more ({(others.length - othersShown).toLocaleString()} left)</Button>
            </div>
          )}
        </>
      )}

      {ready && !search && tab === "hidden" && (
        <>
          <p className="mb-4 text-[13px] text-zinc-400">People you hid or skipped. Open one and choose Unhide to bring them back.</p>
          {!hidden.length && <EmptyState icon={<EyeOff className="size-10" />} title="No one is hidden" />}
          {grid(hidden)}
        </>
      )}

    </div>
  );
}
