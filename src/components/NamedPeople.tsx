import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { ExternalLink, LayoutGrid, Play, Rows2, Tags } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import type { Person, PersonSummary } from "../api/types";
import { personName } from "../lib/faces";
import { formatTotalDuration, fromLibrary, relativeTime, thumbUrl } from "../lib/format";
import { handleCtrlNewTab, middleClickTab, useTabs } from "../tabs";
import { PersonAvatar } from "./PersonPicker";
import { PersonTagPicker } from "./PersonTagPicker";
import { PersonCardsSkeleton } from "./Skeleton";
import { ContextMenu, SelectMenu } from "./ui";
import { playItem } from "./VideoGrid";

type Sort = "videos" | "recent" | "left" | "watched" | "name" | "named";
const SORTS: [Sort, string][] = [
  ["videos", "Most videos"],
  ["recent", "Recently watched"],
  ["left", "Most left to watch"],
  ["watched", "Most watched"],
  ["name", "Name A–Z"],
  ["named", "Recently named"],
];
type View = "cards" | "faces";

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "#"] as const;

function letterOf(name: string): string {
  const ch = name
    .trim()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .charAt(0)
    .toUpperCase();
  return ch >= "A" && ch <= "Z" ? ch : "#";
}

function groupByLetter<T>(items: T[], getName: (item: T) => string): [string, T[]][] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = letterOf(getName(item));
    const bucket = map.get(key);
    if (bucket) bucket.push(item);
    else map.set(key, [item]);
  }
  return LETTERS.filter((l) => map.has(l)).map((l) => [l, map.get(l)!]);
}

/** A remembered choice on this PC (sort, view). */
function usePref<T extends string>(key: string, fallback: T, allowed: readonly T[]) {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key) as T | null;
      return v && allowed.includes(v) ? v : fallback;
    } catch {
      return fallback;
    }
  });
  const set = (v: T) => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      /* storage unavailable */
    }
  };
  return [value, set] as const;
}

function sortSummaries(list: PersonSummary[], sort: Sort) {
  const left = (s: PersonSummary) => s.person.videos - s.watched;
  return [...list].sort((a, b) => {
    switch (sort) {
      case "recent":
        return (b.lastWatchedAt ?? "").localeCompare(a.lastWatchedAt ?? "") || b.person.videos - a.person.videos;
      case "left":
        return left(b) - left(a) || b.person.videos - a.person.videos;
      case "watched":
        return b.watched - a.watched || b.person.videos - a.person.videos;
      case "name":
        return personName(a.person).localeCompare(personName(b.person));
      case "named":
        // Newer people have higher ids; naming usually follows soon after.
        return b.person.id - a.person.id;
      default:
        return b.person.videos - a.person.videos || b.person.faces - a.person.faces;
    }
  });
}

/**
 * Floating A–Z quick-jump scrubber along the right edge of the viewport (beside the scrollbar).
 * Supports both clicking a letter and dragging up/down to scrub smoothly across sections.
 */
function AlphabetRail({
  available,
  containerRef,
}: {
  available: string[];
  containerRef: React.RefObject<HTMLDivElement>;
}) {
  const availableSet = useMemo(() => new Set(available), [available]);
  const [active, setActive] = useState<string>(available[0] ?? "A");
  const [scrubbing, setScrubbing] = useState<string | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  // Keep active letter synced with the section nearest the top of <main>.
  const activeRef = useRef(active);
  activeRef.current = active;
  useEffect(() => {
    const main = containerRef.current?.closest("main");
    if (!main || !available.length) return;
    let sections = Array.from(containerRef.current?.querySelectorAll<HTMLElement>("[data-alpha-section]") ?? []);
    let rafId: number | null = null;
    const measure = () => {
      rafId = null;
      if (draggingRef.current) return;
      if (!sections.length) {
        sections = Array.from(containerRef.current?.querySelectorAll<HTMLElement>("[data-alpha-section]") ?? []);
        if (!sections.length) return;
      }
      const mainTop = main.getBoundingClientRect().top + 88;
      let current = available[0];
      for (const el of sections) {
        if (el.getBoundingClientRect().top <= mainTop) {
          current = el.dataset.alphaSection || current;
        } else {
          break;
        }
      }
      if (current !== activeRef.current) {
        activeRef.current = current;
        setActive(current);
      }
    };
    const schedule = () => {
      if (rafId != null) return;
      rafId = requestAnimationFrame(measure);
    };
    const onResize = () => {
      sections = Array.from(containerRef.current?.querySelectorAll<HTMLElement>("[data-alpha-section]") ?? []);
      schedule();
    };
    measure();
    main.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      if (rafId != null) cancelAnimationFrame(rafId);
      main.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onResize);
    };
  }, [available, containerRef]);

  const jumpTo = useCallback(
    (letter: string, behavior: ScrollBehavior) => {
      const target = containerRef.current?.querySelector<HTMLElement>(`[data-alpha-section="${letter}"]`);
      if (!target) return;
      setActive(letter);
      target.scrollIntoView({ behavior, block: "start" });
    },
    [containerRef],
  );

  // Map a pointer Y coordinate on the rail to the nearest available letter.
  const letterAtPoint = useCallback(
    (clientY: number): string | null => {
      const rail = railRef.current;
      if (!rail || !available.length) return null;
      const shown = availableSet.has("#") ? LETTERS : LETTERS.slice(0, 26);
      const r = rail.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (clientY - r.top) / Math.max(r.height, 1)));
      const idx = Math.min(shown.length - 1, Math.floor(ratio * shown.length));
      const direct = shown[idx];
      if (availableSet.has(direct)) return direct;
      // Snap to the closest available letter so scrubbing never stalls on empty letters.
      let best = available[0];
      let bestDist = Infinity;
      for (const l of available) {
        const d = Math.abs(shown.indexOf(l as (typeof LETTERS)[number]) - idx);
        if (d < bestDist) {
          bestDist = d;
          best = l;
        }
      }
      return best;
    },
    [available, availableSet],
  );

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      if (!draggingRef.current) return;
      const l = letterAtPoint(e.clientY);
      if (l) {
        setScrubbing(l);
        jumpTo(l, "auto");
      }
    };
    const onUp = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      setScrubbing(null);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, [letterAtPoint, jumpTo]);

  if (available.length < 2) return null;
  const shown = availableSet.has("#") ? LETTERS : LETTERS.slice(0, 26);

  return (
    <nav
      aria-label="Jump to letter"
      className="fixed right-3 top-1/2 z-20 -translate-y-1/2 select-none"
    >
      {/* Large floating letter bubble while scrubbing */}
      {scrubbing && (
        <div
          aria-hidden="true"
          className="surface-overlay pointer-events-none absolute right-10 top-1/2 flex size-12 -translate-y-1/2 items-center justify-center rounded-2xl bg-violet-600 text-xl font-bold text-white ring-1 ring-white/25"
        >
          {scrubbing}
        </div>
      )}
      <div
        ref={railRef}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.preventDefault();
          draggingRef.current = true;
          const l = letterAtPoint(e.clientY);
          if (l) {
            setScrubbing(l);
            jumpTo(l, "smooth");
          }
        }}
        className="surface-overlay flex touch-none flex-col items-center rounded-full border border-zinc-800/90 bg-zinc-900/95 px-1 py-1.5"
      >
        {shown.map((letter) => {
          const has = availableSet.has(letter);
          const isCurrent = (scrubbing ?? active) === letter;
          return (
            <button
              key={letter}
              type="button"
              disabled={!has}
              onClick={() => has && jumpTo(letter, "smooth")}
              title={has ? `Jump to ${letter}` : undefined}
              className={clsx(
                "flex h-[18px] min-h-0 w-5 min-w-0 items-center justify-center rounded-full text-[10px] font-semibold leading-none transition-all",
                isCurrent && has
                  ? "bg-violet-600 text-white shadow-xs"
                  : has
                    ? "text-zinc-300 hover:bg-violet-500/20 hover:text-violet-200"
                    : "pointer-events-none text-zinc-600/60",
              )}
            >
              {letter}
            </button>
          );
        })}
      </div>
    </nav>
  );
}

function AlphaHeader({ letter, count }: { letter: string; count: number }) {
  return (
    <div className="mb-3.5 flex items-center gap-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-xl border border-violet-500/30 bg-violet-500/15 text-sm font-bold text-violet-200">
        {letter}
      </span>
      <span className="text-xs font-medium tabular-nums text-subtle">
        {count} {count === 1 ? "person" : "people"}
      </span>
      <div className="h-px flex-1 bg-zinc-800/80" />
    </div>
  );
}

/** Thumbnails of their videos on each card. */
const CARD_THUMBS = 3;

const PersonCard = memo(function PersonCard({
  s,
  onTagClick,
}: {
  s: PersonSummary;
  onTagClick?: (tagId: number) => void;
}) {
  const { person, watched } = s;
  const all = person.videos;
  const done = all > 0 && watched >= all;
  const pct = all ? Math.min(100, (watched / all) * 100) : 0;
  const navigate = useNavigate();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [tagPicker, setTagPicker] = useState<{ x: number; y: number } | null>(null);
  const play = () => s.next && playItem(fromLibrary(s.next.video), s.next.atS > 0 ? { startS: s.next.atS } : {});
  return (
    <>
    {/* The whole card opens their page; the links inside keep it reachable by keyboard. */}
    <article
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("a, button")) return;
        const url = `/people/${person.id}`;
        if (handleCtrlNewTab(e, url)) return;
        navigate(url);
      }}
      {...middleClickTab(`/people/${person.id}`)}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenu({ x: e.clientX, y: e.clientY });
      }}
      className="cv-person-card surface-card group/card flex cursor-pointer flex-col gap-3.5 rounded-[18px] border border-zinc-800/90 bg-zinc-900/60 p-[18px] transition-[transform,border-color,background-color,box-shadow] duration-200 hover:-translate-y-0.5 hover:border-violet-500/50 hover:bg-zinc-900/90 hover:shadow-lg hover:shadow-black/35"
    >
      <div className="flex items-center gap-5">
        <Link to={`/people/${person.id}`} className="shrink-0">
          <PersonAvatar
            face={person.cover}
            name={person.name}
            className="size-[128px] text-2xl outline outline-2 outline-offset-2 outline-transparent transition-[outline-color] group-hover/card:outline-violet-500/70"
          />
        </Link>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Link to={`/people/${person.id}`} className="truncate text-[17px] font-semibold text-zinc-50 group-hover/card:text-violet-200">
            {personName(person)}
          </Link>
          <span className="text-xs text-zinc-400">
            {all} video{all === 1 ? "" : "s"}
            {s.totalSeconds > 0 && ` · ${formatTotalDuration(s.totalSeconds)}`} · {s.lastWatchedAt ? `watched ${relativeTime(s.lastWatchedAt)}` : "never watched"}
          </span>
          {s.topLabel && (
            <span className="inline-flex items-center gap-1.5 text-xs text-zinc-300" title="Most common label on their videos">
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: s.topLabel.color }} />
              <span className="truncate">{s.topLabel.name}</span>
            </span>
          )}
          {person.tags.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1">
              {person.tags.slice(0, 4).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onTagClick?.(t.id);
                  }}
                  title={`Filter by "${t.name}"`}
                  className="inline-flex max-w-full min-h-0 min-w-0 items-center truncate rounded-full border px-2 py-px text-[11px] font-medium transition hover:brightness-125"
                  style={{ borderColor: `${t.color}66`, backgroundColor: `${t.color}22`, color: t.color }}
                >
                  <span className="truncate">{t.name}</span>
                </button>
              ))}
              {person.tags.length > 4 && (
                <span className="rounded-full border border-zinc-700/80 bg-zinc-800/70 px-1.5 py-px text-[11px] text-zinc-400">
                  +{person.tags.length - 4}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {Array.from({ length: CARD_THUMBS }, (_, i) => s.thumbs[i]).map((fp, i) =>
          fp ? (
            <img key={fp} src={thumbUrl(fp)} className="aspect-video w-full rounded-md object-cover" draggable={false} loading="lazy" decoding="async" />
          ) : (
            <div key={`empty${i}`} className="aspect-video rounded-md bg-zinc-800/60" />
          ),
        )}
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex justify-between text-xs">
          <span className="text-zinc-400">
            {watched} of {all} watched
          </span>
          {done ? <span className="text-emerald-400">All watched</span> : <span className="text-violet-300">{all - watched} not watched</span>}
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
          <div className={clsx("h-full", done ? "bg-emerald-400" : "bg-violet-500")} style={{ width: `${pct}%` }} />
        </div>
      </div>

      <div className="flex gap-2">
        <button
          onClick={(e) => {
            // Play without also opening their page.
            e.stopPropagation();
            play();
          }}
          disabled={!s.next}
          title={s.next ? `${s.next.video.filename}, from where they appear` : done ? "Everything's watched: open them to play one again" : "Their drives aren't connected"}
          className={clsx(
            "flex flex-1 items-center justify-center gap-1.5 rounded-[10px] px-3 py-2 text-[13px] font-semibold",
            s.next ? "bg-violet-600 text-white hover:bg-violet-500" : "bg-zinc-800 text-zinc-400",
          )}
        >
          <Play className="size-3.5 fill-current" /> {done ? "All watched" : "Play next unwatched"}
        </button>
        <Link to={`/people/${person.id}`} className="rounded-[10px] bg-zinc-800 px-3.5 py-2 text-[13px] text-zinc-100 hover:bg-zinc-700">
          Open
        </Link>
      </div>
    </article>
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

/** The People tab: who you watched lately, then everyone you've named as cards or faces. */
export const NamedPeople = memo(function NamedPeople({
  named,
  faceGrid,
  filtered = false,
  onTagClick,
}: {
  named: Person[];
  faceGrid: (people: Person[]) => React.ReactNode;
  filtered?: boolean;
  onTagClick?: (tagId: number) => void;
}) {
  const [sort, setSort] = usePref<Sort>("peopleSort", "videos", SORTS.map(([s]) => s));
  const [view, setView] = usePref<View>("peopleView", "cards", ["cards", "faces"]);
  const { data: summaries = [], isLoading } = useQuery({
    // Keyed on the named list and their labels, so naming, merging or labelling refreshes the cards.
    queryKey: ["people", "summaries", named.map((p) => `${p.id}:${p.videos}:${p.tags.map((t) => t.id).join(".")}`).join(",")],
    queryFn: api.peopleSummaries,
    placeholderData: (prev) => prev,
  });
  const { data: recent = [] } = useQuery({ queryKey: ["people", "recently-watched"], queryFn: api.recentlyWatchedPeople });
  const visibleSummaries = useMemo(() => {
    const allowed = new Set(named.map((p) => p.id));
    return summaries.filter((s) => allowed.has(s.person.id));
  }, [summaries, named]);
  const sorted = useMemo(() => sortSummaries(visibleSummaries, sort), [visibleSummaries, sort]);
  const listRef = useRef<HTMLDivElement>(null);

  const isAlpha = sort === "name";
  const sortedFaces = useMemo(() => {
    if (sorted.length) return sorted.map((s) => s.person);
    return isAlpha ? [...named].sort((a, b) => personName(a).localeCompare(personName(b))) : named;
  }, [sorted, named, isAlpha]);

  const cardGroups = useMemo(
    () => (isAlpha ? groupByLetter(sorted, (s) => personName(s.person)) : []),
    [isAlpha, sorted],
  );
  const faceGroups = useMemo(
    () => (isAlpha ? groupByLetter(sortedFaces, personName) : []),
    [isAlpha, sortedFaces],
  );
  const activeLetters = useMemo(
    () => (view === "faces" ? faceGroups : cardGroups).map(([letter]) => letter),
    [view, faceGroups, cardGroups],
  );

  return (
    <>
      {!filtered && recent.length > 0 && (
        <section className="mb-8">
          <div className="mb-3 flex items-baseline gap-2.5">
            <h2 className="text-[17px] font-semibold text-zinc-50">Jump back in</h2>
            <span className="text-[13px] text-zinc-400">people you watched most recently</span>
          </div>
          <div className="no-scrollbar flex gap-2.5 overflow-x-auto">
            {recent.slice(0, 10).map(({ person, lastWatchedAt }) => (
              <Link
                key={person.id}
                to={`/people/${person.id}`}
                className="flex shrink-0 items-center gap-2.5 rounded-full border border-zinc-800 bg-zinc-900/60 py-1.5 pl-1.5 pr-3.5 hover:border-zinc-600"
              >
                <PersonAvatar face={person.cover} name={person.name} className="size-14 text-sm" />
                <span className="flex flex-col">
                  <span className={clsx("text-[13px]", person.name ? "text-zinc-100" : "text-zinc-400")}>{personName(person)}</span>
                  <span className="text-xs text-zinc-400">{relativeTime(lastWatchedAt)}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section className={clsx(isAlpha && activeLetters.length >= 2 && "pr-8")}>
        <div className="mb-3.5 flex flex-wrap items-center gap-3">
          <h2 className="text-[17px] font-semibold text-zinc-50">Your people</h2>
          <span className="text-[13px] text-zinc-400">{named.length}</span>
          <span className="flex-1" />
          <SelectMenu label="Sort" value={sort} options={SORTS} onChange={setSort} />
          <div role="group" aria-label="View" className="flex gap-0.5 rounded-lg border border-zinc-800 bg-zinc-900/60 p-0.5">
            {(
              [
                ["cards", "Cards", Rows2],
                ["faces", "Faces only", LayoutGrid],
              ] as const
            ).map(([v, label, Icon]) => (
              <button
                key={v}
                onClick={() => setView(v)}
                aria-pressed={view === v}
                aria-label={label}
                title={label}
                className={clsx("rounded-md px-2 py-1", view === v ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200")}
              >
                <Icon className="size-4" />
              </button>
            ))}
          </div>
        </div>

        <div ref={listRef}>
          {view === "faces" ? (
            isAlpha ? (
              faceGroups.map(([letter, group]) => (
                <div key={letter} data-alpha-section={letter} className="mb-7 scroll-mt-20">
                  <AlphaHeader letter={letter} count={group.length} />
                  {faceGrid(group)}
                </div>
              ))
            ) : (
              faceGrid(sortedFaces)
            )
          ) : isLoading && !summaries.length ? (
            <PersonCardsSkeleton />
          ) : isAlpha ? (
            cardGroups.map(([letter, group]) => (
              <div key={letter} data-alpha-section={letter} className="mb-8 scroll-mt-20">
                <AlphaHeader letter={letter} count={group.length} />
                <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(380px, 1fr))" }}>
                  {group.map((s) => (
                    <PersonCard key={s.person.id} s={s} onTagClick={onTagClick} />
                  ))}
                </div>
              </div>
            ))
          ) : (
            <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(380px, 1fr))" }}>
              {sorted.map((s) => (
                <PersonCard key={s.person.id} s={s} onTagClick={onTagClick} />
              ))}
            </div>
          )}
        </div>
      </section>

      {isAlpha && <AlphabetRail available={activeLetters} containerRef={listRef} />}
    </>
  );
});
