import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { History, Play, Shuffle, SlidersHorizontal, Trash2, X } from "lucide-react";
import { Fragment, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api } from "../api";
import type { LibraryVideo } from "../api/types";
import { FolderGraphic, folderMeta } from "../components/FolderPreview";
import { HomeLayoutDialog } from "../components/HomeLayoutDialog";
import { PersonAvatar } from "../components/PersonPicker";
import { ScrollRow } from "../components/ScrollRow";
import { browseUrl, parentFolder } from "../components/Sidebar";
import { smartLabelUrl } from "../components/SmartLabelDialog";
import { Button, ConfirmDialog, EmptyState, PageHeader } from "../components/ui";
import { playItem, VideoGrid } from "../components/VideoGrid";
import { faceUrl, personName, useFacesStatus } from "../lib/faces";
import { formatTotalDuration, fromLibrary, relativeTime, thumbSrc } from "../lib/format";
import { useHomeLayout, type HomeSectionId } from "../lib/homeSections";
import { useWatchlist } from "../lib/watchlist";
import { toastError } from "../store";

/** Smart labels that get a row of their own. */
const SMART_ROWS = 3;
const ROW_SIZE = 20;

function groupByDay(videos: LibraryVideo[]) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const t = startOfToday.getTime();
  const day = 86_400_000;
  const groups: [string, LibraryVideo[]][] = [
    ["Today", []],
    ["Yesterday", []],
    ["This week", []],
    ["Earlier", []],
  ];
  for (const v of videos) {
    const at = v.lastWatchedAt ? new Date(v.lastWatchedAt).getTime() : 0;
    const idx = at >= t ? 0 : at >= t - day ? 1 : at >= t - 7 * day ? 2 : 3;
    groups[idx][1].push(v);
  }
  return groups.filter(([, vs]) => vs.length);
}

/** The last reshuffle of the Rediscover row, kept while the app runs so it survives leaving Home. */
let rediscoverSeed: number | null = null;

const hours = (s: number) => (s < 60 ? (s > 0 ? "<1m" : "0m") : formatTotalDuration(s));

/** One sideways-scrolling row of videos with a heading and an optional "See all". */
function Row({ title, hint, seeAll, children }: { title: string; hint?: string; seeAll?: ReactNode; children: ReactNode }) {
  return (
    <section className="mb-8">
      <div className="mb-3 flex items-baseline gap-2.5">
        <h2 className="text-[17px] font-semibold text-zinc-50">{title}</h2>
        {hint && <span className="text-[13px] text-subtle">{hint}</span>}
        <span className="flex-1" />
        {seeAll}
      </div>
      {children}
    </section>
  );
}

const seeAllClass = "text-[13px] text-violet-300 hover:text-violet-200";

/** "This week" at a glance, from the Stats page's numbers. */
function WeekStrip({ addedThisWeek }: { addedThisWeek: number }) {
  const { data: s } = useQuery({ queryKey: ["stats"], queryFn: api.watchStats });
  if (!s) return null;
  const diff = s.thisWeekSeconds - s.lastWeekSeconds;
  const divider = <div className="w-px self-stretch bg-zinc-800" />;
  return (
    <section className="mb-8 flex flex-wrap items-center gap-x-7 gap-y-3 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-5 py-4">
      <div>
        <div className="text-xs text-subtle">This week</div>
        <div className="text-[22px] font-semibold tabular-nums text-zinc-50">
          {hours(s.thisWeekSeconds)}{" "}
          <span className="text-[13px] font-normal text-zinc-400">
            watched{s.thisWeekSeconds || s.lastWeekSeconds ? ` · ${diff >= 0 ? "↑" : "↓"} ${hours(Math.abs(diff))} vs last week` : ""}
          </span>
        </div>
      </div>
      {divider}
      <div>
        <div className="text-xs text-subtle">Streak</div>
        <div className="text-[22px] font-semibold tabular-nums text-zinc-50">
          {s.streakDays} day{s.streakDays === 1 ? "" : "s"}
        </div>
      </div>
      {divider}
      <div>
        <div className="text-xs text-subtle">Added</div>
        <div className="text-[22px] font-semibold tabular-nums text-zinc-50">
          {addedThisWeek} video{addedThisWeek === 1 ? "" : "s"}
        </div>
      </div>
      <span className="flex-1" />
      <Link to="/stats" className={seeAllClass}>
        Open stats
      </Link>
    </section>
  );
}

/** New videos whose faces didn't match anyone you've named: who's in them is yours to say. */
function UnknownFacesRow() {
  const { data: status } = useFacesStatus();
  const { data: videos = [] } = useQuery({ queryKey: ["people", "unknown-faces"], queryFn: api.unknownFaces, enabled: status?.model === "ready" });
  if (!videos.length) return null;
  return (
    <Row
      title="Who's in these?"
      hint="new videos with faces Cinedex couldn't match to anyone you've named"
      seeAll={
        <Link to="/people?tab=who" className={seeAllClass}>
          Name them
        </Link>
      }
    >
      <ScrollRow className="-mx-1 flex gap-4 px-1 pb-1 pt-1">
        {videos.map(({ video, people }) => {
          const src = thumbSrc(video);
          return (
            <div key={video.id} className="flex w-64 shrink-0 flex-col gap-2">
              <button
                onClick={() => playItem(fromLibrary(video), { startS: people[0]?.atS })}
                disabled={!video.online}
                title={`${video.filename}\nPlay from where they appear`}
                className="group/thumb relative aspect-video overflow-hidden rounded-[10px] bg-gradient-to-br from-zinc-800 to-zinc-900 outline outline-2 outline-offset-2 outline-transparent hover:outline-violet-500/60 disabled:opacity-40"
              >
                {src && <img src={src} className="size-full object-cover" draggable={false} loading="lazy" />}
                <span className="absolute inset-0 m-auto flex size-11 items-center justify-center rounded-full bg-violet-600 text-white opacity-0 shadow-lg transition group-hover/thumb:opacity-100 group-focus-visible/thumb:opacity-100 group-has-[:focus-visible]/thumb:opacity-100">
                  <Play className="ml-0.5 size-4 fill-current" />
                </span>
              </button>
              <div className="truncate px-0.5 text-sm text-zinc-200" title={video.filename}>
                {video.filename}
              </div>
              <div className="-mt-1 flex items-center gap-1.5 px-0.5">
                {people.slice(0, 5).map((p) => (
                  <Link key={p.personId} to={`/people/${p.personId}`} title={`${personName({ id: p.personId, name: p.name })}: name them`}>
                    <img
                      src={faceUrl(p.face)}
                      className="size-9 rounded-full object-cover ring-2 ring-zinc-900 hover:ring-violet-500"
                      draggable={false}
                      loading="lazy"
                    />
                  </Link>
                ))}
                {people.length > 5 && <span className="text-xs text-subtle">+{people.length - 5}</span>}
              </div>
            </div>
          );
        })}
      </ScrollRow>
    </Row>
  );
}

/** People in the videos you've watched lately, the most recent first. */
function PeopleRow() {
  const { data: people = [] } = useQuery({
    queryKey: ["people", "recently-watched"],
    queryFn: api.recentlyWatchedPeople,
  });
  if (!people.length) return null;
  return (
    <Row
      title="People you've watched"
      hint="in the videos you watched lately"
      seeAll={
        <Link to="/people" className={seeAllClass}>
          See all
        </Link>
      }
    >
      <ScrollRow className="-mx-1 flex gap-2 px-1 pb-1 pt-1">
        {people.map(({ person, lastWatchedAt, watched }) => (
          <Link
            key={person.id}
            to={`/people/${person.id}`}
            className="group/face flex w-36 shrink-0 flex-col items-center gap-1.5 rounded-xl px-1 py-2"
            title={`${personName(person)}: ${watched} of their videos watched`}
          >
            <PersonAvatar
              face={person.cover}
              name={person.name}
              className="size-[120px] text-2xl outline outline-2 outline-offset-2 outline-transparent transition group-hover/face:outline-violet-500/70"
            />
            <span className={clsx("max-w-full truncate text-sm", person.name ? "text-zinc-100" : "text-zinc-400")}>{personName(person)}</span>
            <span className="-mt-1 text-xs text-subtle">watched {relativeTime(lastWatchedAt)}</span>
          </Link>
        ))}
      </ScrollRow>
    </Row>
  );
}

/** Videos and folders saved to the Watchlist, in the exact order of the Watchlist page. */
function WatchlistRow() {
  const navigate = useNavigate();
  const { data: items = [] } = useWatchlist();
  const shown = items.slice(0, ROW_SIZE);
  const folderPaths = shown.flatMap((i) => (i.folder?.exists ? [i.folder.path] : []));
  const { data: previews = [] } = useQuery({
    queryKey: ["folder-previews", "watchlist", folderPaths.join("|")],
    queryFn: () => api.folderPreviews(folderPaths),
    enabled: folderPaths.length > 0,
  });
  if (!items.length) return null;

  const done = items.filter((i) => i.done).length;
  const toWatch = items.length - done;
  const hint = toWatch > 0 ? `${toWatch} to watch${done ? ` · ${done} done` : ""}` : `${done} done`;

  const previewByPath = new Map(previews.map((p) => [p.path.toLowerCase(), p]));
  const videos = shown.flatMap((i) => (i.video ? [fromLibrary(i.video)] : []));
  const videoById = new Map(videos.map((card, index) => [card.videoId!, { card, index }]));

  return (
    <Row
      title="Watchlist"
      hint={hint}
      seeAll={
        <Link to="/watchlist" className={seeAllClass}>
          See all
        </Link>
      }
    >
      <VideoGrid
        layout="row"
        items={videos}
        renderRowItems={(renderVideo) =>
          shown.map((item) => {
            if (item.folder) {
              const f = item.folder;
              const preview = previewByPath.get(f.path.toLowerCase());
              const counts = f.exists ? folderMeta(preview) : "folder not found";
              const meta = [counts, parentFolder(f.path)].filter(Boolean).join(" · ");
              return (
                <div
                  key={`watchlist-folder-${item.id}`}
                  onClick={() => f.exists && navigate(browseUrl(f.path))}
                  className={clsx("group cursor-pointer", (item.done || !f.exists) && "opacity-50")}
                >
                  <FolderGraphic preview={preview} />
                  <div className="mt-2 h-[38px] overflow-hidden px-0.5">
                    <div className={clsx("truncate text-sm leading-5 text-zinc-200", item.done && "line-through")} title={f.name}>
                      {f.name}
                    </div>
                    <div className="mt-0.5 truncate text-[13px] leading-4 text-zinc-400" title={meta}>
                      {meta}
                    </div>
                  </div>
                </div>
              );
            }
            const entry = item.video ? videoById.get(item.video.id) : undefined;
            return entry ? renderVideo(entry.card, entry.index) : null;
          })
        }
      />
    </Row>
  );
}

/** The shape of Home while its data loads: the week strip and a few rows of cards, shimmering. */
function HomeSkeleton() {
  const bar = "shimmer rounded";
  return (
    <div aria-busy="true" aria-label="Loading Home">
      <div className="mb-5 flex items-end justify-between">
        <div className={clsx(bar, "h-6 w-24")} />
        <div className={clsx(bar, "h-8 w-28 rounded-lg")} />
      </div>
      <div className="mb-8 flex items-center gap-7 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-5 py-4">
        {[40, 24, 28].map((w, i) => (
          <div key={i} className="flex flex-col gap-2">
            <div className={clsx(bar, "h-3 w-14")} />
            <div className={bar} style={{ height: 22, width: `${w * 4}px` }} />
          </div>
        ))}
      </div>
      {[0, 1, 2].map((row) => (
        <section key={row} className="mb-8">
          <div className={clsx(bar, "mb-3 h-5 w-44")} />
          <div className="flex gap-4 overflow-hidden">
            {Array.from({ length: 6 }, (_, i) => (
              <div key={i} className="w-64 shrink-0">
                <div className="shimmer aspect-video rounded-[10px]" />
                <div className={clsx(bar, "mt-2.5 h-3.5 w-48")} />
                <div className={clsx(bar, "mt-2 h-3 w-28")} />
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function Home() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["home"], queryFn: api.getHome });
  const { data: smart = [] } = useQuery({ queryKey: ["smart-labels"], queryFn: api.listSmartLabels });
  const { data: watchlist = [] } = useWatchlist();
  const smartRows = smart.filter((s) => s.count > 0).slice(0, SMART_ROWS);
  const smartResults = useQueries({
    queries: smartRows.map((s) => ({ queryKey: ["search", s.query], queryFn: () => api.search(s.query) })),
  });
  const [confirmClear, setConfirmClear] = useState(false);
  // Until shuffled, Rediscover shows the day's picks from the Home data.
  const [seed, setSeed] = useState(rediscoverSeed);
  const { data: shuffled, isFetching: shuffling } = useQuery({
    queryKey: ["rediscover", seed],
    queryFn: () => api.shuffleRediscover(seed!),
    enabled: seed != null,
    placeholderData: keepPreviousData,
  });
  const reshuffle = () => {
    rediscoverSeed = Math.floor(Math.random() * 2 ** 31);
    setSeed(rediscoverSeed);
  };
  const [allHistory, setAllHistory] = useState(false);
  const { layout, setLayout, reset: resetLayout } = useHomeLayout();
  const [customizing, setCustomizing] = useState(false);

  const removeMenu = (videoId: number | null) => [
    {
      label: "Remove from history",
      icon: <X className="size-3.5" />,
      onClick: async () => {
        if (videoId == null) return;
        try {
          await api.removeFromHistory(videoId);
          qc.invalidateQueries();
        } catch (e) {
          toastError(e);
        }
      },
    },
  ];

  if (isLoading || !data) return <HomeSkeleton />;
  const hasHistory = data.recent.length > 0;
  const rediscover = seed != null && shuffled ? shuffled : data.rediscover;
  const hasLibrary = hasHistory || data.recentlyAdded.length > 0 || watchlist.length > 0;

  // Each section by id, so they can be shown in the order chosen in Customize.
  const sections: Record<HomeSectionId, ReactNode> = {
    week: hasLibrary && <WeekStrip addedThisWeek={data.addedThisWeek} />,
    continue: data.continueWatching.length > 0 && (
      <Row title="Continue watching" hint={`${data.continueWatching.length} in progress`}>
        <VideoGrid layout="row" items={data.continueWatching.map(fromLibrary)} extraMenu={(i) => removeMenu(i.videoId)} />
      </Row>
    ),
    watchlist: <WatchlistRow />,
    added: data.recentlyAdded.length > 0 && (
      <Row
        title="Recently added"
        hint={data.addedThisWeek ? `${data.addedThisWeek} this week` : undefined}
        seeAll={
          <Link to={`/search?q=${encodeURIComponent("added:30d")}`} className={seeAllClass}>
            See all
          </Link>
        }
      >
        <VideoGrid layout="row" items={data.recentlyAdded.map(fromLibrary)} />
      </Row>
    ),
    people: <PeopleRow />,
    unknown: <UnknownFacesRow />,
    smart: smartRows.map((s, i) => {
      const videos = smartResults[i]?.data ?? [];
      if (!videos.length) return null;
      return (
        <Row
          key={s.id}
          title={s.name}
          hint={`smart label · ${s.count.toLocaleString()} video${s.count === 1 ? "" : "s"}`}
          seeAll={
            <Link to={smartLabelUrl(s)} className={seeAllClass}>
              See all
            </Link>
          }
        >
          <VideoGrid layout="row" items={videos.slice(0, ROW_SIZE).map(fromLibrary)} />
        </Row>
      );
    }),
    rediscover: rediscover.length > 0 && (
      <Row
        title="Rediscover"
        hint="over a year old, never watched"
        seeAll={
          <button onClick={reshuffle} className={clsx(seeAllClass, "flex items-center gap-1.5")} title="Show a different handful">
            <Shuffle className={clsx("size-3.5", shuffling && "animate-pulse")} /> Shuffle
          </button>
        }
      >
        <VideoGrid layout="row" items={rediscover.map(fromLibrary)} />
      </Row>
    ),
    recent: hasHistory && (
      <Row
        title="Recently watched"
        seeAll={
          <button onClick={() => setAllHistory((a) => !a)} className={seeAllClass}>
            {allHistory ? "Show less" : "See all"}
          </button>
        }
      >
        {allHistory ? (
          groupByDay(data.recent).map(([label, videos]) => (
            <div key={label} className="mb-6">
              <h3 className="mb-3 text-sm font-semibold text-zinc-300">
                {label} <span className="font-normal text-subtle">· {videos.length}</span>
              </h3>
              <VideoGrid items={videos.map(fromLibrary)} extraMenu={(i) => removeMenu(i.videoId)} />
            </div>
          ))
        ) : (
          <VideoGrid layout="row" items={data.recent.slice(0, ROW_SIZE).map(fromLibrary)} extraMenu={(i) => removeMenu(i.videoId)} />
        )}
      </Row>
    ),
  };

  return (
    <div>
      <PageHeader
        title="Home"
        actions={
          <>
            {hasHistory && (
              <Button variant="ghost" onClick={() => setConfirmClear(true)}>
                <Trash2 className="size-4" /> Clear history
              </Button>
            )}
            <Button variant="ghost" onClick={() => setCustomizing(true)} title="Reorder, show or hide the sections">
              <SlidersHorizontal className="size-4" /> Customize
            </Button>
          </>
        }
      />

      {!hasLibrary && (
        <EmptyState icon={<History className="size-10" />} title="Nothing here yet">
          Browse a drive in the sidebar and double-click a video to play it. Your progress, new videos and watch history will
          show up here.
        </EmptyState>
      )}

      {layout.order
        .filter((id) => !layout.hidden.includes(id))
        .map((id) => (
          <Fragment key={id}>{sections[id]}</Fragment>
        ))}

      {customizing && <HomeLayoutDialog layout={layout} onChange={setLayout} onReset={resetLayout} onClose={() => setCustomizing(false)} />}
      {confirmClear && (
        <ConfirmDialog
          title="Clear watch history?"
          message="This removes all history and resume positions. Tags and watched marks are kept."
          confirmLabel="Clear history"
          danger
          onConfirm={() => api.clearHistory().then(() => qc.invalidateQueries(), toastError)}
          onClose={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
