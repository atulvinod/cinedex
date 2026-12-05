import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, ChevronLeft, ChevronRight, EyeOff, Play, Sparkles } from "lucide-react";
import { Fragment, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import type { Person } from "../api/types";
import { faceUrl } from "../lib/faces";
import { formatDuration, fromLibrary, thumbSrc } from "../lib/format";
import { toastError } from "../store";
import { PersonAvatar } from "./PersonPicker";
import { matchesFilter } from "./QuickFilter";
import { playItem } from "./VideoGrid";

type Outcome = "named" | "skipped";

/** People already named offered while typing. */
const MATCHES = 6;

function Key({ children }: { children: string }) {
  return (
    <kbd className="rounded-md border border-zinc-700/90 bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[11px] text-zinc-300">
      {children}
    </kbd>
  );
}

/**
 * Name the people Cinedex keeps seeing, one at a time: their face from several videos, where they
 * appear, and suggested names (from file names, and named people who look alike). Enter saves and
 * moves on, Tab leaves them for later, Esc hides them.
 */
export function WhoQueue({ people, named, frequentFrom }: { people: Person[]; named: Person[]; frequentFrom: number }) {
  const qc = useQueryClient();
  // The order is fixed when the tab opens, so naming someone doesn't reshuffle the list.
  const [queue, setQueue] = useState<Person[]>(people);
  const [done, setDone] = useState<Map<number, Outcome>>(new Map());
  const [at, setAt] = useState(0);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  // The highlighted entry in the dropdown of people already named (-1: none), and whether it's open.
  const [pick, setPick] = useState(-1);
  const [listOpen, setListOpen] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  // People who turn up while indexing join the end of the queue.
  useEffect(() => {
    setQueue((q) => {
      const known = new Set(q.map((p) => p.id));
      const fresh = people.filter((p) => !known.has(p.id));
      return fresh.length ? [...q, ...fresh] : q;
    });
  }, [people]);

  const current = queue[at];
  const id = current?.id;
  const { data: appearances = [] } = useQuery({ queryKey: ["people", "appearances", id], queryFn: () => api.personAppearances(id!), enabled: id != null });
  const { data: suggestions = [] } = useQuery({ queryKey: ["people", "names", id], queryFn: () => api.nameSuggestions(id!), enabled: id != null });
  const { data: alike = [] } = useQuery({ queryKey: ["people", "alike", id], queryFn: () => api.similarPeople(id!), enabled: id != null });
  const lookalikes = alike.filter((a) => a.person.name && a.similarity >= 0.4).slice(0, 3);

  useEffect(() => {
    setName("");
    input.current?.focus();
  }, [id]);

  // People already named that match what's typed: names starting with it first, then the most videos.
  const typed = name.trim();
  const matches = typed
    ? named
        .filter((p) => matchesFilter(p.name!, typed))
        .sort((a, b) => {
          const sa = a.name!.toLowerCase().startsWith(typed.toLowerCase()) ? 0 : 1;
          const sb = b.name!.toLowerCase().startsWith(typed.toLowerCase()) ? 0 : 1;
          return sa - sb || b.videos - a.videos;
        })
        .slice(0, MATCHES)
    : [];
  const showList = listOpen && matches.length > 0;

  /** The next person still to do, after `from` (wrapping round), or the end. */
  const advance = (from: number, marks: Map<number, Outcome>) => {
    for (let step = 1; step <= queue.length; step++) {
      const i = (from + step) % queue.length;
      if (!marks.has(queue[i].id)) return setAt(i);
    }
    setAt(queue.length);
  };

  const finish = (outcome: Outcome) => {
    const marks = new Map(done).set(current.id, outcome);
    setDone(marks);
    advance(at, marks);
    qc.invalidateQueries({ queryKey: ["people"] });
  };

  const save = async (chosen?: string) => {
    const typed = (chosen ?? name).trim();
    if (!typed || !current || busy) return;
    setBusy(true);
    try {
      // A name someone already has means it's them: merge rather than make a second person.
      const same = named.find((p) => p.name?.toLowerCase() === typed.toLowerCase());
      if (same) await api.mergePeople(same.id, [current.id]);
      else await api.renamePerson(current.id, typed);
      finish("named");
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    if (!current) return;
    try {
      await api.hidePerson(current.id, true);
      finish("skipped");
    } catch (e) {
      toastError(e);
    }
  };

  if (!queue.length) {
    return <div className="py-24 text-center text-sm text-subtle">Nobody waiting for a name. People show up here as Cinedex finds them.</div>;
  }
  if (!current) {
    return (
      <div className="flex flex-col items-center gap-3 py-24 text-center">
        <span className="flex size-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-400 ring-1 ring-inset ring-emerald-500/30">
          <Check className="size-7" />
        </span>
        <div className="text-base font-semibold text-zinc-100">That's everyone for now</div>
        <div className="text-sm text-zinc-400">
          {[...done.values()].filter((o) => o === "named").length} named, {[...done.values()].filter((o) => o === "skipped").length} skipped.
        </div>
        {queue.some((p) => !done.has(p.id)) && (
          <button onClick={() => advance(-1, done)} className="text-sm text-violet-300 hover:text-violet-200">
            Go back to the ones left for later
          </button>
        )}
      </div>
    );
  }

  const left = queue.filter((p) => !done.has(p.id)).length;
  const completedCount = done.size;
  const pct = queue.length ? (completedCount / queue.length) * 100 : 0;
  const go = (dir: 1 | -1) => setAt((i) => (i + dir + queue.length) % queue.length);

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
      <section aria-label="Name this person" className="surface-card overflow-hidden rounded-[20px] border border-zinc-800/90 bg-zinc-900/60">
        {/* Session progress bar flush along top edge */}
        <div className="h-1 bg-zinc-800/90">
          <div
            className="h-full bg-gradient-to-r from-violet-600 to-violet-400 transition-[width] duration-300"
            style={{ width: `${pct}%` }}
          />
        </div>

        <div className="p-7">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 text-[13px] text-zinc-400">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-zinc-800/90 px-2.5 py-0.5 text-xs font-semibold tabular-nums text-zinc-200">
                {at + 1} / {queue.length}
              </span>
              <span>{left} left to name</span>
              {completedCount > 0 && (
                <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-300">
                  {completedCount} done this session
                </span>
              )}
            </div>
            <span className="flex gap-1.5">
              <button
                onClick={() => go(-1)}
                aria-label="Previous person"
                className="rounded-lg border border-zinc-700/80 bg-zinc-900/70 p-1.5 text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800"
              >
                <ChevronLeft className="size-4" />
              </button>
              <button
                onClick={() => go(1)}
                aria-label="Next person"
                className="rounded-lg border border-zinc-700/80 bg-zinc-900/70 p-1.5 text-zinc-300 transition-colors hover:border-zinc-600 hover:bg-zinc-800"
              >
                <ChevronRight className="size-4" />
              </button>
            </span>
          </div>

          <div className="flex flex-wrap gap-8">
            <div className="relative flex flex-col items-center gap-3">
              {/* Soft ambient radial spotlight behind the face */}
              <div
                aria-hidden="true"
                className="pointer-events-none absolute -inset-4 rounded-full opacity-80 blur-2xl"
                style={{ background: "radial-gradient(circle, color-mix(in oklab, var(--color-violet-500) 24%, transparent), transparent 70%)" }}
              />
              <Link to={`/people/${current.id}`} title="See all their videos" className="relative">
                <img
                  src={faceUrl(current.cover)}
                  className="size-[200px] rounded-full object-cover shadow-2xl shadow-black/50 ring-2 ring-violet-500/85 ring-offset-4 ring-offset-zinc-900 transition-transform duration-200 hover:scale-[1.02]"
                  draggable={false}
                />
              </Link>
              <div className="relative text-[13px] text-zinc-400">
                In <b className="font-semibold text-zinc-50">{current.videos} video{current.videos === 1 ? "" : "s"}</b> · {current.faces} faces
              </div>
            </div>

            <div className="flex min-w-[320px] flex-1 flex-col gap-4">
              <div>
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">The same face in other videos</div>
                <div className="flex flex-wrap gap-2">
                  {appearances.slice(0, 8).map((a) => (
                    <img
                      key={a.id}
                      src={faceUrl(a.face)}
                      className="size-[78px] rounded-xl object-cover ring-1 ring-white/10 transition-transform duration-150 hover:scale-105"
                      draggable={false}
                      loading="lazy"
                      title={a.video.filename}
                    />
                  ))}
                </div>
              </div>

              <label className="relative flex flex-col gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-subtle">Who is this?</span>
                <input
                  ref={input}
                  value={name}
                  role="combobox"
                  aria-expanded={showList}
                  aria-autocomplete="list"
                  onChange={(e) => {
                    setName(e.target.value);
                    setPick(-1);
                    setListOpen(true);
                  }}
                  onBlur={() => setListOpen(false)}
                  onFocus={() => setListOpen(true)}
                  onKeyDown={(e) => {
                    if (showList && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
                      e.preventDefault();
                      const step = e.key === "ArrowDown" ? 1 : -1;
                      // Wraps through "nothing highlighted" (-1), so Enter can still save what's typed.
                      setPick((i) => ((i + 1 + step + matches.length + 1) % (matches.length + 1)) - 1);
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      // A highlighted person: this is them, merge straight away.
                      save(showList && pick >= 0 && pick < matches.length ? matches[pick].name! : undefined);
                    } else if (e.key === "Escape" && showList) {
                      e.preventDefault();
                      e.stopPropagation();
                      setListOpen(false);
                    } else if (e.key === "Tab" && !e.shiftKey) {
                      e.preventDefault();
                      advance(at, done);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      skip();
                    }
                  }}
                  placeholder="Type a name, or pick a suggestion"
                  className="rounded-xl border border-zinc-700/90 bg-zinc-950/90 px-4 py-3 text-lg text-zinc-50 shadow-[inset_0_1px_2px_rgba(0,0,0,0.35)] outline-none transition-all placeholder:text-subtle focus:border-violet-500 focus:ring-4 focus:ring-violet-500/15"
                />
                {showList && (
                  <ul
                    role="listbox"
                    aria-label="People you've named"
                    className="animate-overlay-in surface-overlay absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/95 p-1 backdrop-blur-xl"
                  >
                    {matches.map((p, i) => (
                      <li key={p.id} role="option" aria-selected={i === pick}>
                        <button
                          type="button"
                          // Before the input loses focus, which would close the list.
                          onMouseDown={(e) => {
                            e.preventDefault();
                            save(p.name!);
                          }}
                          onMouseEnter={() => setPick(i)}
                          className={clsx(
                            "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors",
                            i === pick && "bg-violet-600/20",
                          )}
                        >
                          <PersonAvatar face={p.cover} name={p.name} className="size-9 shrink-0 text-xs" />
                          <span className="min-w-0 flex-1 truncate text-sm text-zinc-100">{p.name}</span>
                          <span className="text-xs text-zinc-400">
                            {p.videos} video{p.videos === 1 ? "" : "s"}
                          </span>
                          <span className={clsx("text-xs", i === pick ? "text-violet-300" : "text-subtle")}>It's them · merge</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </label>

              {(suggestions.length > 0 || lookalikes.length > 0) && (
                <div className="flex flex-wrap gap-2">
                  {suggestions.map((s, i) => (
                    <button
                      key={s.name}
                      onClick={() => {
                        setName(s.name);
                        input.current?.focus();
                      }}
                      title={`In the file or folder names of ${s.videos} of their ${s.of} videos`}
                      className={clsx(
                        "flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-[13px] text-zinc-100 transition-colors",
                        i === 0
                          ? "border-violet-500/60 bg-violet-500/15 hover:bg-violet-500/25"
                          : "border-zinc-700/80 bg-zinc-900 hover:border-zinc-500",
                      )}
                    >
                      <span className="flex size-6 items-center justify-center rounded-full bg-violet-600/30 text-violet-200">
                        <Sparkles className="size-3.5" />
                      </span>
                      <span className="text-zinc-400">Suggested:</span> {s.name}
                    </button>
                  ))}
                  {lookalikes.map((a) => (
                    <button
                      key={a.person.id}
                      onClick={() => {
                        setName(a.person.name!);
                        input.current?.focus();
                      }}
                      title="A named person whose face is close; saving merges them"
                      className="flex items-center gap-2 rounded-full border border-zinc-700/80 bg-zinc-900 py-1 pl-1 pr-3 text-[13px] text-zinc-100 transition-colors hover:border-violet-500/50"
                    >
                      <img src={faceUrl(a.person.cover)} className="size-6 rounded-full object-cover" draggable={false} />
                      <span className="text-zinc-400">Looks like:</span> {a.person.name}
                      <span className="text-subtle">· {a.similarity >= 0.6 ? "Very likely" : a.similarity >= 0.5 ? "Likely" : "Possibly"}</span>
                    </button>
                  ))}
                </div>
              )}

              <div className="mt-1 flex flex-wrap items-center gap-2">
                <button
                  onClick={() => save()}
                  disabled={!name.trim() || busy}
                  className="inline-flex items-center gap-2 rounded-xl bg-violet-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-violet-950/50 ring-1 ring-inset ring-white/15 transition-all hover:bg-violet-500 active:scale-[0.98] disabled:opacity-40"
                >
                  Save and next
                </button>
                <button
                  onClick={() => advance(at, done)}
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-700/70 bg-zinc-800/90 px-4 py-2.5 text-sm font-medium text-zinc-100 transition-colors hover:bg-zinc-700"
                >
                  Not sure, later
                </button>
                <button
                  onClick={skip}
                  className="inline-flex items-center gap-2 rounded-xl border border-zinc-800 bg-zinc-950/40 px-4 py-2.5 text-sm text-zinc-300 transition-colors hover:border-zinc-700 hover:bg-zinc-800/80 hover:text-zinc-100"
                >
                  <EyeOff className="size-4" /> Skip
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-subtle">
                <span className="inline-flex items-center gap-1.5">
                  <Key>Enter</Key> save &amp; next
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Key>Tab</Key> later
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <Key>Esc</Key> hide person
                </span>
              </div>
            </div>
          </div>

          <div className="mt-7">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">Where they appear</div>
            <ul className="divide-y divide-zinc-800/75 overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-950/35">
              {appearances.slice(0, 4).map((a) => {
                const src = thumbSrc(a.video);
                return (
                  <li key={a.id} className="group/app flex items-center gap-3 px-3 py-2 transition-colors hover:bg-zinc-800/40">
                    <button
                      type="button"
                      disabled={!a.video.online}
                      onClick={() => playItem(fromLibrary(a.video), { startS: a.atS })}
                      className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-zinc-800 ring-1 ring-white/10 disabled:opacity-40"
                      title={`Play from ${formatDuration(a.atS)}`}
                    >
                      {src && <img src={src} className="size-full object-cover" draggable={false} loading="lazy" />}
                      {a.video.online && (
                        <span className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover/app:opacity-100">
                          <span className="flex size-7 items-center justify-center rounded-full bg-violet-600/95 text-white shadow">
                            <Play className="ml-0.5 size-3.5 fill-current" />
                          </span>
                        </span>
                      )}
                    </button>
                    <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-200" title={a.video.path ?? a.video.filename}>
                      {a.video.filename}
                    </span>
                    <span className="rounded-md bg-zinc-800/90 px-2 py-0.5 text-xs tabular-nums text-zinc-300">
                      at {formatDuration(a.atS)}
                    </span>
                    <button
                      onClick={() => playItem(fromLibrary(a.video), { startS: a.atS })}
                      disabled={!a.video.online}
                      className="flex items-center gap-1 rounded-lg border border-zinc-700/80 bg-zinc-900/70 px-2.5 py-1 text-xs font-medium text-zinc-200 transition-colors hover:border-violet-500/50 hover:bg-violet-500/15 hover:text-white disabled:opacity-40"
                    >
                      <Play className="size-3 fill-current" /> Play
                    </button>
                  </li>
                );
              })}
            </ul>
            {current.videos > 4 && (
              <Link to={`/people/${current.id}`} className="mt-2.5 inline-block text-[13px] font-medium text-violet-300 hover:text-violet-200">
                All {current.videos} videos →
              </Link>
            )}
          </div>
        </div>
      </section>

      <aside
        aria-label="Up next"
        className="surface-card max-h-[calc(100vh-11rem)] overflow-y-auto rounded-[20px] border border-zinc-800/90 bg-zinc-900/60 px-2.5 py-3.5 lg:sticky lg:top-20"
      >
        <div className="px-2 pb-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">Up next</div>
        {queue.map((p, i) => {
          const outcome = done.get(p.id);
          // Where the queue moves on to people seen in only a video or two.
          const rarely = p.videos < frequentFrom && (i === 0 || queue[i - 1].videos >= frequentFrom);
          const active = i === at;
          return (
            <Fragment key={p.id}>
              {rarely && (
                <div className="mt-2 border-t border-zinc-800 px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-subtle">
                  Seen in 1–2 videos
                </div>
              )}
              <button
                aria-current={active}
                onClick={() => setAt(i)}
                className={clsx(
                  "relative flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition-colors",
                  active ? "bg-zinc-800/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]" : "hover:bg-zinc-800/55",
                  outcome && "opacity-50",
                )}
              >
                {active && <span className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-violet-400" />}
                <img src={faceUrl(p.cover)} className="size-10 shrink-0 rounded-full object-cover ring-1 ring-white/10" draggable={false} loading="lazy" decoding="async" />
                <span className={clsx("flex-1 truncate text-[13px]", active ? "font-medium text-zinc-50" : outcome ? "text-zinc-400" : "text-zinc-200")}>
                  {outcome === "named" ? "Named" : outcome === "skipped" ? "Skipped" : `In ${p.videos} video${p.videos === 1 ? "" : "s"}`}
                </span>
                {outcome === "named" && <Check className="size-3.5 text-emerald-400" />}
              </button>
            </Fragment>
          );
        })}
      </aside>
    </div>
  );
}
