import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { BarChart3, CheckCircle2, Clock, Film, Flame, Play } from "lucide-react";
import { useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import type { WatchStats } from "../api/types";
import { Skeleton } from "../components/Skeleton";
import { EmptyState, PageHeader } from "../components/ui";
import { playItem } from "../components/VideoGrid";
import { formatSize, formatTotalDuration, fromLibrary, thumbSrc } from "../lib/format";

/** "45m", "2h 14m"; from 10 hours on the minutes are noise, so "31h", "1,820h". */
const hours = (s: number) => {
  if (s < 60) return s > 0 ? "<1m" : "0m";
  if (s >= 10 * 3600) return `${Math.round(s / 3600).toLocaleString()}h`;
  return formatTotalDuration(s);
};
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const weekLabel = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

function Tile({
  label,
  value,
  detail,
  icon,
  tone = "violet",
}: {
  label: string;
  value: string;
  detail?: ReactNode;
  icon?: ReactNode;
  tone?: "violet" | "amber" | "emerald" | "sky";
}) {
  const toneClass = {
    violet: "bg-violet-500/15 text-violet-300 ring-violet-500/25",
    amber: "bg-amber-500/15 text-amber-300 ring-amber-500/25",
    emerald: "bg-emerald-500/15 text-emerald-300 ring-emerald-500/25",
    sky: "bg-sky-500/15 text-sky-300 ring-sky-500/25",
  }[tone];
  return (
    <div className="surface-card rounded-2xl border border-zinc-800/85 bg-zinc-900/50 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="text-xs font-medium text-subtle">{label}</div>
        {icon && <span className={clsx("flex size-7 items-center justify-center rounded-lg ring-1 ring-inset", toneClass)}>{icon}</span>}
      </div>
      <div className="mt-1.5 text-2xl font-bold tracking-tight tabular-nums text-zinc-50">{value}</div>
      {detail && <div className="mt-1 text-xs text-zinc-400">{detail}</div>}
    </div>
  );
}

function Card({ title, subtitle, children }: { title: string; subtitle?: string; children: ReactNode }) {
  return (
    <section className="surface-card rounded-2xl border border-zinc-800/85 bg-zinc-900/50 p-5">
      <h2 className="font-semibold text-zinc-100">{title}</h2>
      {subtitle && <p className="mt-0.5 text-xs text-subtle">{subtitle}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** "Nice" axis maximum and step for an hours axis. */
function hourTicks(maxSeconds: number): number[] {
  const maxH = Math.max(maxSeconds / 3600, 1);
  const step = [0.5, 1, 2, 5, 10, 20, 50].find((s) => maxH / s <= 4) ?? 100;
  return Array.from({ length: Math.ceil(maxH / step) + 1 }, (_, i) => i * step);
}

function WeeklyChart({ weeks }: { weeks: WatchStats["weeks"] }) {
  const [hover, setHover] = useState<number | null>(null);
  const ticks = hourTicks(Math.max(...weeks.map((w) => w.seconds)));
  const top = ticks[ticks.length - 1] * 3600;
  return (
    <div>
      {/* Top padding keeps the highest axis label clear of the card subtitle. */}
      <div className="relative mt-3 flex h-44">
        {/* Y axis: hours, recessive. */}
        <div className="relative w-10 shrink-0">
          {ticks.map((t) => (
            <span key={t} className="absolute right-2 translate-y-1/2 text-xs tabular-nums text-subtle" style={{ bottom: `${(t * 3600 / top) * 100}%` }}>
              {t}h
            </span>
          ))}
        </div>
        <div className="relative flex-1">
          {ticks.map((t) => (
            <div key={t} className="absolute inset-x-0 border-t border-zinc-800/70" style={{ bottom: `${(t * 3600 / top) * 100}%` }} />
          ))}
          <div className="absolute inset-0 flex items-end gap-1">
            {weeks.map((w, i) => {
              const isCurrent = i === weeks.length - 1;
              const active = hover === i;
              return (
                <div
                  key={w.start}
                  className="relative flex h-full flex-1 items-end"
                  onMouseEnter={() => setHover(i)}
                  onMouseLeave={() => setHover(null)}
                >
                  <div
                    className={clsx(
                      "w-full rounded-t-md transition-all duration-150",
                      isCurrent && "ring-1 ring-inset ring-white/20",
                    )}
                    style={{
                      height: `${(w.seconds / top) * 100}%`,
                      minHeight: w.seconds > 0 ? 3 : 0,
                      backgroundImage: active || isCurrent
                        ? "linear-gradient(to top, var(--color-violet-600), var(--color-violet-300))"
                        : "linear-gradient(to top, color-mix(in oklab, var(--color-violet-700) 85%, transparent), var(--color-violet-500))",
                      boxShadow: active || isCurrent ? "0 0 12px color-mix(in oklab, var(--color-violet-500) 40%, transparent)" : undefined,
                    }}
                  />
                  {active && (
                    <div className="animate-overlay-in surface-overlay pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 -translate-x-1/2 whitespace-nowrap rounded-lg border border-zinc-700/80 bg-zinc-900/95 px-2.5 py-1.5 text-xs backdrop-blur-md">
                      <div className="text-zinc-400">{isCurrent ? "This week" : `Week of ${weekLabel(w.start)}`}</div>
                      <div className="font-semibold text-zinc-100">
                        {hours(w.seconds)} · {plural(w.sessions, "session")}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="ml-10 mt-1.5 flex gap-1">
        {weeks.map((w, i) => (
          <span key={w.start} className={clsx("flex-1 text-center text-xs", i === weeks.length - 1 ? "font-medium text-violet-300" : "text-subtle")}>
            {i % 2 === 1 || i === weeks.length - 1 ? (i === weeks.length - 1 ? "This week" : weekLabel(w.start)) : ""}
          </span>
        ))}
      </div>
      <details className="mt-3 text-xs text-subtle">
        <summary className="cursor-pointer select-none hover:text-zinc-300">Show as a table</summary>
        <table className="mt-2 w-full max-w-sm">
          <tbody>
            {weeks.map((w) => (
              <tr key={w.start} className="border-b border-zinc-800/70">
                <td className="py-1 text-zinc-400">Week of {weekLabel(w.start)}</td>
                <td className="py-1 text-right tabular-nums text-zinc-200">{hours(w.seconds)}</td>
                <td className="py-1 text-right tabular-nums">{plural(w.sessions, "session")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

/** Horizontal bars for one measure; text stays in text colours, an optional dot carries identity. */
function BarList({ rows }: { rows: { key: string; label: string; dot?: string; value: number; text: string; onClick?: () => void }[] }) {
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.key} title={`${r.label}: ${r.text}`}>
          <div className="mb-1 flex items-center gap-2 text-sm">
            {r.dot && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: r.dot }} />}
            <button
              disabled={!r.onClick}
              onClick={r.onClick}
              className="min-w-0 flex-1 truncate text-left text-zinc-200 enabled:hover:text-white enabled:hover:underline"
            >
              {r.label}
            </button>
            <span className="shrink-0 text-xs tabular-nums text-zinc-400">{r.text}</span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-zinc-800/80">
            <div
              className="h-full rounded-full transition-[width] duration-300"
              style={{
                width: `${(r.value / max) * 100}%`,
                minWidth: r.value > 0 ? 4 : 0,
                backgroundImage: r.dot
                  ? `linear-gradient(to right, ${r.dot}aa, ${r.dot})`
                  : "linear-gradient(to right, var(--color-violet-600), var(--color-violet-400))",
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function StatsPage() {
  const navigate = useNavigate();
  const { data: s, isLoading } = useQuery({ queryKey: ["stats"], queryFn: api.watchStats });

  if (isLoading || !s) {
    return (
      <div aria-busy="true" aria-label="Loading stats" className="max-w-5xl space-y-5">
        <PageHeader title="Stats" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4">
              <Skeleton className="h-3 w-28" />
              <Skeleton className="mt-2 h-7 w-20" />
              <Skeleton className="mt-2 h-3 w-36" />
            </div>
          ))}
        </div>
        <div className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-5">
          <Skeleton className="h-4 w-44" />
          <Skeleton className="mt-1.5 h-3 w-72" />
          <Skeleton className="mt-4 h-44 w-full rounded-lg" />
        </div>
        <div className="grid gap-5 lg:grid-cols-2">
          {[0, 1].map((i) => (
            <div key={i} className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-5">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="mt-1.5 mb-4 h-3 w-56" />
              <div className="space-y-3">
                {Array.from({ length: 4 }, (_, j) => (
                  <div key={j}>
                    <div className="mb-1.5 flex justify-between">
                      <Skeleton className="h-3.5 w-24" />
                      <Skeleton className="h-3 w-20" />
                    </div>
                    <Skeleton className="h-2 w-full rounded-full" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const diff = s.thisWeekSeconds - s.lastWeekSeconds;
  const unwatchedPct = s.libraryVideos ? Math.round((s.libraryUnwatched / s.libraryVideos) * 100) : 0;
  const totalRes = s.resolutions.reduce((n, b) => n + b.count, 0) || 1;

  return (
    <div className="max-w-5xl space-y-5">
      <PageHeader
        title="Stats"
        subtitle={`${hours(s.totalSeconds)} watched across ${plural(s.sessions, "session")} · library of ${plural(s.libraryVideos, "video")}, ${formatSize(s.librarySize)}`}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile
          label="Watched this week"
          icon={<Clock className="size-3.5" />}
          tone="violet"
          value={hours(s.thisWeekSeconds)}
          detail={
            s.lastWeekSeconds === 0 && s.thisWeekSeconds === 0 ? (
              "Nothing last week either"
            ) : (
              <span className={diff >= 0 ? "text-emerald-300" : "text-zinc-400"}>
                {diff >= 0 ? "↑" : "↓"} {hours(Math.abs(diff))} vs last week
              </span>
            )
          }
        />
        <Tile
          label="Current streak"
          icon={<Flame className="size-3.5" />}
          tone="amber"
          value={plural(s.streakDays, "day")}
          detail={s.streakDays ? "Days in a row with something watched" : "Watch something to start one"}
        />
        <Tile
          label="Finished"
          icon={<CheckCircle2 className="size-3.5" />}
          tone="emerald"
          value={s.videosFinished.toLocaleString()}
          detail={`of ${plural(s.videosStarted, "video")} you've started`}
        />
        <Tile
          label="Unwatched"
          icon={<Film className="size-3.5" />}
          tone="sky"
          value={`${unwatchedPct}%`}
          detail={`${s.libraryUnwatched.toLocaleString()} of ${plural(s.libraryVideos, "video")} · ${hours(s.librarySeconds)} in total`}
        />
      </div>

      {s.sessions === 0 ? (
        <EmptyState icon={<BarChart3 className="size-10" />} title="No watch history yet">
          Play something and your viewing time will show up here.
        </EmptyState>
      ) : (
        <Card title="Time watched per week" subtitle={`The last ${s.weeks.length} weeks · a session counts how long the player was open, up to the video's length`}>
          <WeeklyChart weeks={s.weeks} />
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card title="Most-watched labels" subtitle="Time watched in videos with each label">
          {s.topLabels.length ? (
            <BarList
              rows={s.topLabels.map((l) => ({
                key: String(l.id),
                label: l.name,
                dot: l.color,
                value: l.seconds,
                text: `${hours(l.seconds)} · ${plural(l.videos, "video")}`,
                onClick: () => navigate(`/labels/${l.id}`),
              }))}
            />
          ) : (
            <p className="text-sm text-subtle">Watch labelled videos to see which labels you spend time on.</p>
          )}
        </Card>

        <Card title="Library by resolution" subtitle="All videos Cinedex knows about">
          <BarList
            rows={s.resolutions
              .filter((b) => b.count > 0)
              .map((b) => ({
                key: b.label,
                label: b.label,
                value: b.count,
                text: `${b.count.toLocaleString()} · ${Math.round((b.count / totalRes) * 100)}%`,
                onClick:
                  b.label === "Unknown" ? undefined : () => navigate(`/search?q=${encodeURIComponent(`res:${b.label.toLowerCase()}`)}`),
              }))}
          />
        </Card>
      </div>

      {s.mostPlayed.length > 0 && (
        <Card title="Most played" subtitle="By number of times opened">
          <ul className="divide-y divide-zinc-800/70">
            {s.mostPlayed.map(({ video, sessions, seconds }, i) => {
              const src = thumbSrc(video);
              return (
                <li key={video.id} className="group flex items-center gap-3 py-2">
                  <span className="w-5 text-right text-sm tabular-nums text-subtle">{i + 1}</span>
                  <div className="relative aspect-video w-20 shrink-0 overflow-hidden rounded bg-zinc-800">
                    {src ? (
                      <img src={src} className="size-full object-cover" draggable={false} />
                    ) : (
                      <Film className="m-auto mt-2 size-5 text-subtle" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className={clsx("truncate text-sm", video.online ? "text-zinc-200" : "text-subtle")}>{video.filename}</div>
                    <div className="text-xs text-subtle">
                      {plural(sessions, "play")} · {hours(seconds)} watched
                    </div>
                  </div>
                  {video.online && (
                    <button
                      onClick={() => playItem(fromLibrary(video))}
                      className="rounded-md p-1.5 text-zinc-400 opacity-0 hover:bg-zinc-800 hover:text-zinc-100 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100"
                      title="Play"
                    >
                      <Play className="size-4" />
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </Card>
      )}
    </div>
  );
}
