import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { LayoutGrid, Play, Rows2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import type { Person, PersonSummary } from "../api/types";
import { faceUrl, personName } from "../lib/faces";
import { formatTotalDuration, fromLibrary, relativeTime, thumbUrl } from "../lib/format";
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

/** Thumbnails of their videos on each card. */
const CARD_THUMBS = 3;

function PersonCard({ s }: { s: PersonSummary }) {
  const { person, watched } = s;
  const all = person.videos;
  const done = all > 0 && watched >= all;
  const pct = all ? Math.min(100, (watched / all) * 100) : 0;
  const navigate = useNavigate();
  const play = () => s.next && playItem(fromLibrary(s.next.video), { startS: s.next.atS });
  return (
    // The whole card opens their page; the links inside keep it reachable by keyboard.
    <article
      onClick={() => navigate(`/people/${person.id}`)}
      className="group/card flex cursor-pointer flex-col gap-3.5 rounded-[18px] border border-zinc-800 bg-zinc-900/60 p-[18px] transition hover:border-violet-500/60 hover:bg-zinc-900"
    >
      <div className="flex items-center gap-5">
        <Link to={`/people/${person.id}`} className="shrink-0">
          <img
            src={faceUrl(person.cover)}
            className="size-[128px] rounded-full object-cover outline outline-2 outline-offset-2 outline-transparent transition group-hover/card:outline-violet-500/70"
            draggable={false}
            loading="lazy"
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
            <span className="inline-flex items-center gap-1.5 text-xs text-zinc-300">
              <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: s.topLabel.color }} />
              <span className="truncate">{s.topLabel.name}</span>
            </span>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        {Array.from({ length: CARD_THUMBS }, (_, i) => s.thumbs[i]).map((fp, i) =>
          fp ? (
            <img key={fp} src={thumbUrl(fp)} className="aspect-video w-full rounded-md object-cover" draggable={false} loading="lazy" />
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
  );
}

/** The People tab: who you watched lately, then everyone you've named as cards or faces. */
export function NamedPeople({ named, faceGrid }: { named: Person[]; faceGrid: (people: Person[]) => React.ReactNode }) {
  const [sort, setSort] = usePref<Sort>("peopleSort", "videos", SORTS.map(([s]) => s));
  const [view, setView] = usePref<View>("peopleView", "cards", ["cards", "faces"]);
  const { data: summaries = [], isLoading } = useQuery({
    // Keyed on the named list, so naming or merging someone refreshes the cards.
    queryKey: ["people", "summaries", named.map((p) => `${p.id}:${p.videos}`).join(",")],
    queryFn: api.peopleSummaries,
    placeholderData: (prev) => prev,
  });
  const { data: recent = [] } = useQuery({ queryKey: ["people", "recently-watched"], queryFn: api.recentlyWatchedPeople });
  const sorted = sortSummaries(summaries, sort);

  return (
    <>
      {recent.length > 0 && (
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
                <img src={faceUrl(person.cover)} className="size-14 rounded-full object-cover" draggable={false} loading="lazy" />
                <span className="flex flex-col">
                  <span className={clsx("text-[13px]", person.name ? "text-zinc-100" : "text-zinc-400")}>{personName(person)}</span>
                  <span className="text-[11px] text-zinc-400">{relativeTime(lastWatchedAt)}</span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="mb-3.5 flex flex-wrap items-center gap-3">
          <h2 className="text-[17px] font-semibold text-zinc-50">Your people</h2>
          <span className="text-[13px] text-zinc-400">{named.length}</span>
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

        {view === "faces" ? (
          faceGrid(sorted.length ? sorted.map((s) => s.person) : named)
        ) : isLoading && !summaries.length ? (
          <div className="py-16 text-center text-sm text-zinc-500">Gathering everyone's videos…</div>
        ) : (
          <div className="grid gap-4" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(380px, 1fr))" }}>
            {sorted.map((s) => (
              <PersonCard key={s.person.id} s={s} />
            ))}
          </div>
        )}
      </section>
    </>
  );
}
