import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Cpu, Download, ExternalLink, EyeOff, Pause, Play, Square, Tags, Users, X, Zap } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import type { FacesStatus, Person, Tag } from "../api/types";
import { NamedPeople } from "../components/NamedPeople";
import { PersonAvatar } from "../components/PersonPicker";
import { PersonTagPicker } from "../components/PersonTagPicker";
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

const PersonFace = memo(function PersonFace({
  person,
  size = FACE,
  onTagClick,
}: {
  person: Person;
  size?: number;
  onTagClick?: (tagId: number) => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [tagPicker, setTagPicker] = useState<{ x: number; y: number } | null>(null);
  const firstTag = person.tags[0];
  return (
    <>
      <Link
        to={`/people/${person.id}`}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenu({ x: e.clientX, y: e.clientY });
        }}
        className="cv-person-face group/face flex flex-col items-center gap-1.5 rounded-xl px-1 py-2.5 outline-none focus-visible:ring-2 focus-visible:ring-violet-400"
        title={person.tags.length ? `${personName(person)} · ${person.tags.map((t) => t.name).join(", ")}` : personName(person)}
      >
        <div className="relative shrink-0" style={{ width: size, height: size }}>
          <PersonAvatar
            face={person.cover}
            name={person.name}
            className="size-full text-2xl outline outline-2 outline-offset-2 outline-transparent transition-[outline-color] group-hover/face:outline-violet-500/70"
          />
          {firstTag && (
            <button
              type="button"
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onTagClick?.(firstTag.id);
              }}
              title={`${person.tags.map((t) => t.name).join(", ")}\nClick to filter by "${firstTag.name}"`}
              className="pointer-events-none absolute bottom-1.5 left-1/2 inline-flex max-w-[calc(100%-16px)] min-h-0 min-w-0 -translate-x-1/2 translate-y-0.5 items-center gap-1 rounded-full bg-zinc-950/80 px-2 py-0.5 text-[11px] font-medium text-zinc-100 opacity-0 shadow-md shadow-black/50 ring-1 ring-white/15 backdrop-blur-md transition-all duration-150 hover:bg-zinc-900/95 group-hover/face:pointer-events-auto group-hover/face:translate-y-0 group-hover/face:opacity-100 group-focus-visible/face:pointer-events-auto group-focus-visible/face:translate-y-0 group-focus-visible/face:opacity-100 group-has-[:focus-visible]/face:pointer-events-auto group-has-[:focus-visible]/face:translate-y-0 group-has-[:focus-visible]/face:opacity-100"
            >
              <span className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: firstTag.color }} />
              <span className="truncate">{firstTag.name}</span>
              {person.tags.length > 1 && <span className="shrink-0 text-zinc-400">+{person.tags.length - 1}</span>}
            </button>
          )}
        </div>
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
            {
              label: "Edit labels…",
              icon: <Tags className="size-3.5" />,
              onClick: () => setTagPicker({ x: menu.x, y: menu.y }),
            },
          ]}
        />
      )}
      {tagPicker && <PersonTagPicker person={person} x={tagPicker.x} y={tagPicker.y} onClose={() => setTagPicker(null)} />}
    </>
  );
});

/** Unnamed people in at least this many videos are worth asking about. */
const ASK_FROM_VIDEOS = 3;
/** Someone in only one video, from fewer frames than this, is a passer-by and not listed. */
const MIN_FACES_ONCE = 3;
const PAGE = 120;

type Tab = "people" | "who" | "others" | "hidden";

interface PeopleViewState {
  tab: Tab;
  search: string;
  unlabelledOnly: boolean;
  matchMode: "all" | "any";
  othersShown: number;
}

/** Remember each history visit's tab, filter, and pagination so Back restores the exact view and height. */
const peopleViewStates = new Map<string, PeopleViewState>();

/** Every grid of faces uses the same size, so the tabs look alike. */
const FACE_GRID = { gridTemplateColumns: `repeat(auto-fill, minmax(${FACE + 32}px, 1fr))` };

export function PeoplePage() {
  const loc = useLocation();
  const saved = peopleViewStates.get(loc.key);
  const { data: status } = useFacesStatus();
  const { data: people = [], isLoading } = useQuery({
    queryKey: ["people", "all"],
    queryFn: api.listPeople,
    placeholderData: (prev) => prev,
  });
  const { data: allTags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  // Other pages can open a tab or label filter directly, e.g. /people?tab=who or /people?label=3.
  const [params, setParams] = useSearchParams();
  const asked = params.get("tab");
  const urlLabelParam = params.get("label");
  const parseUrlLabels = (raw: string | null) =>
    raw
      ? raw
          .split(",")
          .map(Number)
          .filter((n) => Number.isFinite(n) && n > 0)
      : [];
  const [search, setSearch] = useState(() => saved?.search ?? "");
  const [tab, setTab] = useState<Tab>(
    () => saved?.tab ?? (asked === "who" || asked === "others" || asked === "hidden" ? asked : "people"),
  );
  const [selectedTags, setSelectedTags] = useState<number[]>(() => parseUrlLabels(urlLabelParam));
  const [unlabelledOnly, setUnlabelledOnly] = useState(() => saved?.unlabelledOnly ?? false);
  const [matchMode, setMatchMode] = useState<"all" | "any">(() => saved?.matchMode ?? "all");
  const [othersShown, setOthersShown] = useState(() => saved?.othersShown ?? PAGE);
  const navigate = useNavigate();
  const toast = useUi((s) => s.toast);

  useEffect(() => {
    peopleViewStates.set(loc.key, { tab, search, unlabelledOnly, matchMode, othersShown });
  }, [loc.key, tab, search, unlabelledOnly, matchMode, othersShown]);

  // Sync if navigated to /people?label=<id> externally while already mounted.
  const prevUrlLabelRef = useRef(urlLabelParam);
  useEffect(() => {
    if (prevUrlLabelRef.current === urlLabelParam) return;
    prevUrlLabelRef.current = urlLabelParam;
    const ids = parseUrlLabels(urlLabelParam);
    setSelectedTags(ids);
    if (ids.length) {
      setUnlabelledOnly(false);
      setTab("people");
    }
  }, [urlLabelParam]);

  const syncLabelParam = useCallback(
    (nextIds: number[]) => {
      const nextRaw = nextIds.length ? nextIds.join(",") : null;
      prevUrlLabelRef.current = nextRaw;
      const next = new URLSearchParams(params);
      if (nextRaw) next.set("label", nextRaw);
      else next.delete("label");
      setParams(next, { replace: true });
    },
    [params, setParams],
  );

  const toggleTag = useCallback(
    (tagId: number) => {
      setUnlabelledOnly(false);
      setSelectedTags((cur) => {
        const next = cur.includes(tagId) ? cur.filter((id) => id !== tagId) : [...cur, tagId];
        syncLabelParam(next);
        return next;
      });
    },
    [syncLabelParam],
  );

  const clearLabelFilter = useCallback(() => {
    setSelectedTags([]);
    setUnlabelledOnly(false);
    syncLabelParam([]);
  }, [syncLabelParam]);

  const visible = useMemo(() => people.filter((p) => !p.hidden), [people]);
  const named = useMemo(() => visible.filter((p) => p.name), [visible]);
  const who = useMemo(() => visible.filter((p) => !p.name && p.videos >= ASK_FROM_VIDEOS), [visible]);
  const others = useMemo(
    () => visible.filter((p) => !p.name && p.videos < ASK_FROM_VIDEOS && (p.videos > 1 || p.faces >= MIN_FACES_ONCE)),
    [visible],
  );
  const hidden = useMemo(() => people.filter((p) => p.hidden), [people]);

  const hasLabelFilter = selectedTags.length > 0 || unlabelledOnly;
  const matchesLabels = useCallback(
    (p: Person) => {
      if (unlabelledOnly) return p.tags.length === 0;
      if (!selectedTags.length) return true;
      if (matchMode === "any") return selectedTags.some((id) => p.tags.some((t) => t.id === id));
      return selectedTags.every((id) => p.tags.some((t) => t.id === id));
    },
    [selectedTags, unlabelledOnly, matchMode],
  );

  // Labels currently assigned to people in the active view (plus any active filter chips).
  const labelScope = search ? visible : tab === "others" ? others : tab === "hidden" ? hidden : named;
  const availableLabels = useMemo(() => {
    const map = new Map<number, { tag: Tag; count: number }>();
    for (const p of labelScope) {
      for (const t of p.tags) {
        const existing = map.get(t.id);
        if (existing) existing.count += 1;
        else map.set(t.id, { tag: t, count: 1 });
      }
    }
    // Keep selected labels visible even when their count in this view is 0 so they can be cleared.
    for (const id of selectedTags) {
      if (!map.has(id)) {
        const found = allTags.find((t) => t.id === id);
        if (found) map.set(id, { tag: { id: found.id, name: found.name, color: found.color }, count: 0 });
      }
    }
    return [...map.values()].sort((a, b) => b.count - a.count || a.tag.name.localeCompare(b.tag.name));
  }, [labelScope, selectedTags, allTags]);

  const filteredNamed = useMemo(() => (hasLabelFilter ? named.filter(matchesLabels) : named), [named, hasLabelFilter, matchesLabels]);
  const filteredOthers = useMemo(() => (hasLabelFilter ? others.filter(matchesLabels) : others), [others, hasLabelFilter, matchesLabels]);
  const filteredHidden = useMemo(() => (hasLabelFilter ? hidden.filter(matchesLabels) : hidden), [hidden, hasLabelFilter, matchesLabels]);

  // Typing searches everyone but hidden people, whichever tab is open (respecting any active label filter).
  const found = useMemo(
    () => (search ? visible.filter((p) => matchesFilter(personName(p), search) && matchesLabels(p)) : []),
    [search, visible, matchesLabels],
  );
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
          <PersonFace key={p.id} person={p} onTagClick={toggleTag} />
        ))}
      </div>
    ),
    [toggleTag],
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

      {ready && (tab !== "who" || !!search) && (availableLabels.length > 0 || hasLabelFilter) && (
        <div className="surface-card mb-6 flex flex-wrap items-center gap-1.5 rounded-2xl border border-zinc-800/80 bg-zinc-900/50 px-3.5 py-2.5">
          <span className="mr-1 inline-flex items-center gap-1.5 text-xs font-medium text-subtle">
            <Tags className="size-3.5" /> Labels
          </span>
          {availableLabels.map(({ tag, count }) => {
            const active = selectedTags.includes(tag.id);
            return (
              <button
                key={tag.id}
                type="button"
                onClick={() => toggleTag(tag.id)}
                className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium transition-all"
                style={
                  active
                    ? { backgroundColor: tag.color, borderColor: tag.color, color: "white" }
                    : { borderColor: `${tag.color}55`, backgroundColor: `${tag.color}12`, color: tag.color }
                }
              >
                <span>{tag.name}</span>
                <span className={clsx("tabular-nums", active ? "text-white/80" : "opacity-70")}>{count}</span>
              </button>
            );
          })}
          {availableLabels.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (unlabelledOnly) {
                  setUnlabelledOnly(false);
                } else {
                  setSelectedTags([]);
                  syncLabelParam([]);
                  setUnlabelledOnly(true);
                }
              }}
              className={clsx(
                "rounded-full border px-2.5 py-0.5 text-xs font-medium transition-all",
                unlabelledOnly
                  ? "border-violet-500 bg-violet-600 text-white"
                  : "border-zinc-700/80 bg-zinc-900/50 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200",
              )}
            >
              Unlabelled
            </button>
          )}
          {hasLabelFilter && (
            <div className="ml-auto flex items-center gap-2">
              {selectedTags.length >= 2 && (
                <button
                  type="button"
                  onClick={() => setMatchMode((m) => (m === "all" ? "any" : "all"))}
                  title={matchMode === "all" ? "Showing people with all selected labels (click to match any)" : "Showing people with any selected label (click to match all)"}
                  className="rounded-md border border-zinc-700/80 bg-zinc-800/80 px-2 py-0.5 text-xs text-zinc-300 transition-colors hover:border-zinc-600 hover:text-zinc-100"
                >
                  {matchMode === "all" ? "Match all" : "Match any"}
                </button>
              )}
              <button
                type="button"
                onClick={clearLabelFilter}
                className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="size-3" /> Clear
              </button>
            </div>
          )}
        </div>
      )}

      {ready && isLoading && !people.length && (tab === "people" && !search ? <PersonCardsSkeleton /> : <FaceGridSkeleton />)}

      {ready && !isLoading && search && (
        <>
          {!found.length && (
            <EmptyState
              icon={<Users className="size-10" />}
              title={hasLabelFilter ? `No one matching “${search}” with these labels` : `No one called “${search}”`}
            >
              {hasLabelFilter && (
                <button onClick={clearLabelFilter} className="text-violet-300 hover:text-violet-200">
                  Clear label filter
                </button>
              )}
            </EmptyState>
          )}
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

          {!isLoading && named.length > 0 && hasLabelFilter && !filteredNamed.length && (
            <EmptyState icon={<Tags className="size-10" />} title="No people match these labels">
              <button onClick={clearLabelFilter} className="text-violet-300 hover:text-violet-200">
                Clear label filter
              </button>
            </EmptyState>
          )}

          {filteredNamed.length > 0 && (
            <NamedPeople named={filteredNamed} faceGrid={grid} filtered={hasLabelFilter} onTagClick={toggleTag} />
          )}

        </>
      )}

      {/* People seen in only a video or two come last: worth merging, but less likely to matter. */}
      {ready && !search && tab === "who" && <WhoQueue people={[...who, ...others]} named={named} frequentFrom={ASK_FROM_VIDEOS} />}

      {ready && !search && tab === "others" && (
        <>
          <p className="mb-4 text-[13px] text-zinc-400">
            Seen in only one or two videos: mostly passers-by. They also come last in Who's this?, after everyone seen more often.
          </p>
          {!filteredOthers.length && (
            <EmptyState icon={<Users className="size-10" />} title={hasLabelFilter ? "No one here matches these labels" : "No one here"}>
              {hasLabelFilter && (
                <button onClick={clearLabelFilter} className="text-violet-300 hover:text-violet-200">
                  Clear label filter
                </button>
              )}
            </EmptyState>
          )}
          {grid(filteredOthers.slice(0, othersShown))}
          {filteredOthers.length > othersShown && (
            <div className="mt-5 flex justify-center">
              <Button onClick={() => setOthersShown((n) => n + PAGE)}>
                Show more ({(filteredOthers.length - othersShown).toLocaleString()} left)
              </Button>
            </div>
          )}
        </>
      )}

      {ready && !search && tab === "hidden" && (
        <>
          <p className="mb-4 text-[13px] text-zinc-400">People you hid or skipped. Open one and choose Unhide to bring them back.</p>
          {!filteredHidden.length && (
            <EmptyState icon={<EyeOff className="size-10" />} title={hasLabelFilter ? "No hidden people match these labels" : "No one is hidden"}>
              {hasLabelFilter && (
                <button onClick={clearLabelFilter} className="text-violet-300 hover:text-violet-200">
                  Clear label filter
                </button>
              )}
            </EmptyState>
          )}
          {grid(filteredHidden)}
        </>
      )}

    </div>
  );
}
