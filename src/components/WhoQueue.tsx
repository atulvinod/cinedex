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
import { matchesFilter } from "./QuickFilter";
import { playItem } from "./VideoGrid";

type Outcome = "named" | "skipped";

/** People already named offered while typing. */
const MATCHES = 6;

function Key({ children }: { children: string }) {
  return <kbd className="rounded-[5px] border border-b-2 border-zinc-600 bg-zinc-800 px-1.5 font-sans text-[11px] text-zinc-300">{children}</kbd>;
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
    return <div className="py-24 text-center text-sm text-zinc-500">Nobody waiting for a name. People show up here as Cinedex finds them.</div>;
  }
  if (!current) {
    return (
      <div className="flex flex-col items-center gap-3 py-24 text-center">
        <Check className="size-9 text-emerald-400" />
        <div className="text-base text-zinc-100">That's everyone for now</div>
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
  const go = (dir: 1 | -1) => setAt((i) => (i + dir + queue.length) % queue.length);

  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
      <section aria-label="Name this person" className="rounded-[18px] border border-zinc-800 bg-zinc-900/60 p-7">
        <div className="mb-5 flex items-center justify-between text-[13px] text-zinc-400">
          <span>
            {at + 1} of {queue.length} · {left} still to name · the most frequent first, then people seen once or twice
          </span>
          <span className="flex gap-2">
            <button onClick={() => go(-1)} aria-label="Previous person" className="rounded-lg border border-zinc-700 p-1.5 text-zinc-300 hover:bg-zinc-800">
              <ChevronLeft className="size-4" />
            </button>
            <button onClick={() => go(1)} aria-label="Next person" className="rounded-lg border border-zinc-700 p-1.5 text-zinc-300 hover:bg-zinc-800">
              <ChevronRight className="size-4" />
            </button>
          </span>
        </div>

        <div className="flex flex-wrap gap-7">
          <div className="flex flex-col items-center gap-2.5">
            <Link to={`/people/${current.id}`} title="See all their videos">
              <img
                src={faceUrl(current.cover)}
                className="size-[200px] rounded-full object-cover ring-2 ring-violet-500 ring-offset-4 ring-offset-zinc-900"
                draggable={false}
              />
            </Link>
            <div className="text-[13px] text-zinc-400">
              In <b className="font-semibold text-zinc-50">{current.videos} video{current.videos === 1 ? "" : "s"}</b> · {current.faces} faces
            </div>
          </div>

          <div className="flex min-w-[340px] flex-1 flex-col gap-4">
            <div>
              <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">The same face in other videos</div>
              <div className="flex flex-wrap gap-2">
                {appearances.slice(0, 8).map((a) => (
                  <img key={a.id} src={faceUrl(a.face)} className="size-[84px] rounded-xl object-cover" draggable={false} loading="lazy" title={a.video.filename} />
                ))}
              </div>
            </div>

            <label className="relative flex flex-col gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Who is this?</span>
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
                className="rounded-xl border-2 border-violet-600 bg-zinc-950 px-4 py-3 text-lg text-zinc-50 outline-none placeholder:text-zinc-600 focus:border-violet-400"
              />
              {showList && (
                <ul
                  role="listbox"
                  aria-label="People you've named"
                  className="absolute inset-x-0 top-full z-30 mt-1.5 overflow-hidden rounded-xl border border-zinc-700 bg-zinc-900 py-1 shadow-2xl shadow-black/60"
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
                        className={clsx("flex w-full items-center gap-3 px-3 py-2 text-left", i === pick && "bg-zinc-800")}
                      >
                        <img src={faceUrl(p.cover)} className="size-9 shrink-0 rounded-full object-cover" draggable={false} />
                        <span className="min-w-0 flex-1 truncate text-sm text-zinc-100">{p.name}</span>
                        <span className="text-xs text-zinc-400">
                          {p.videos} video{p.videos === 1 ? "" : "s"}
                        </span>
                        <span className={clsx("text-xs", i === pick ? "text-violet-300" : "text-zinc-500")}>It's them · merge</span>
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
                      "flex items-center gap-2 rounded-full border py-1 pl-1 pr-3 text-[13px] text-zinc-100",
                      i === 0 ? "border-violet-600 bg-violet-950" : "border-zinc-700 bg-zinc-900 hover:border-zinc-500",
                    )}
                  >
                    <span className="flex size-6 items-center justify-center rounded-full bg-violet-900 text-violet-100">
                      <Sparkles className="size-3.5" />
                    </span>
                    <span className="text-zinc-400">From file names:</span> {s.name}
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
                    className="flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900 py-1 pl-1 pr-3 text-[13px] text-zinc-100 hover:border-zinc-500"
                  >
                    <img src={faceUrl(a.person.cover)} className="size-6 rounded-full object-cover" draggable={false} />
                    <span className="text-zinc-400">Looks like:</span> {a.person.name}
                    <span className="text-zinc-500">· {a.similarity >= 0.6 ? "Very likely" : a.similarity >= 0.5 ? "Likely" : "Possibly"}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="mt-1 flex flex-wrap items-center gap-2.5">
              <button
                onClick={() => save()}
                disabled={!name.trim() || busy}
                className="flex items-center gap-2 rounded-[10px] bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
              >
                Save and next <Key>Enter</Key>
              </button>
              <button onClick={() => advance(at, done)} className="flex items-center gap-2 rounded-[10px] bg-zinc-800 px-4 py-2.5 text-sm text-zinc-100 hover:bg-zinc-700">
                Not sure, later <Key>Tab</Key>
              </button>
              <button onClick={skip} className="flex items-center gap-2 rounded-[10px] border border-zinc-700 px-4 py-2.5 text-sm text-zinc-300 hover:bg-zinc-800">
                <EyeOff className="size-4" /> Skip, nobody I know <Key>Esc</Key>
              </button>
            </div>
          </div>
        </div>

        <div className="mt-7">
          <div className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Where they appear</div>
          <ul>
            {appearances.slice(0, 4).map((a) => {
              const src = thumbSrc(a.video);
              return (
                <li key={a.id} className="flex items-center gap-3 border-t border-zinc-800 py-2">
                  <div className="aspect-video w-24 shrink-0 overflow-hidden rounded-md bg-zinc-800">
                    {src && <img src={src} className="size-full object-cover" draggable={false} loading="lazy" />}
                  </div>
                  <span className="min-w-0 flex-1 truncate text-[13px] text-zinc-300" title={a.video.path ?? a.video.filename}>
                    {a.video.filename}
                  </span>
                  <span className="text-xs text-zinc-400">at {formatDuration(a.atS)}</span>
                  <button
                    onClick={() => playItem(fromLibrary(a.video), { startS: a.atS })}
                    disabled={!a.video.online}
                    className="flex items-center gap-1 rounded-[7px] border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 hover:bg-zinc-800 disabled:opacity-40"
                  >
                    <Play className="size-3" /> Play
                  </button>
                </li>
              );
            })}
          </ul>
          {current.videos > 4 && (
            <Link to={`/people/${current.id}`} className="mt-2 inline-block text-[13px] text-violet-300 hover:text-violet-200">
              All {current.videos} videos
            </Link>
          )}
        </div>
      </section>

      <aside aria-label="Up next" className="max-h-[calc(100vh-9rem)] overflow-y-auto rounded-[18px] border border-zinc-800 bg-zinc-900/60 px-2.5 py-3.5 lg:sticky lg:top-20">
        <div className="px-2 pb-2 text-[11px] font-semibold uppercase tracking-wider text-zinc-400">Up next</div>
        {queue.map((p, i) => {
          const outcome = done.get(p.id);
          // Where the queue moves on to people seen in only a video or two.
          const rarely = p.videos < frequentFrom && (i === 0 || queue[i - 1].videos >= frequentFrom);
          return (
            <Fragment key={p.id}>
              {rarely && (
                <div className="mt-2 border-t border-zinc-800 px-2 pb-1 pt-3 text-[11px] font-semibold uppercase tracking-wider text-zinc-500">
                  Seen in 1–2 videos
                </div>
              )}
              <button
                aria-current={i === at}
                onClick={() => setAt(i)}
                className={clsx(
                  "flex w-full items-center gap-2.5 rounded-[10px] px-2 py-1.5 text-left",
                  i === at ? "bg-zinc-800" : "hover:bg-zinc-800/60",
                  outcome && "opacity-50",
                )}
              >
                <img src={faceUrl(p.cover)} className="size-10 shrink-0 rounded-full object-cover" draggable={false} loading="lazy" />
                <span className={clsx("flex-1 truncate text-[13px]", outcome ? "text-zinc-400" : "text-zinc-200")}>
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

