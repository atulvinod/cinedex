import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { Cpu, Download, Pause, Play, Users, Zap } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../api";
import type { FacesStatus, Person } from "../api/types";
import { Button, EmptyState } from "../components/ui";
import { faceUrl, personName, useFacesStatus } from "../lib/faces";
import { formatSize } from "../lib/format";
import { timeLeft } from "../lib/visual";
import { toastError } from "../store";

type Filter = "main" | "named" | "once" | "hidden";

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
                <button onClick={() => api.facesCancelDownload().catch(toastError)} className="mt-2 text-xs text-zinc-500 hover:text-zinc-300">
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

  const left = s.total - s.indexed;
  if (left <= 0 && !s.working) return null;
  const pct = s.total ? (s.indexed / s.total) * 100 : 0;
  const eta = s.working ? timeLeft(left, s.secondsPerVideo) : null;
  return (
    <div className="mb-5 flex items-center gap-4 rounded-xl border border-zinc-800/80 bg-zinc-900/40 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-baseline justify-between gap-3 text-xs">
          <span className="truncate text-zinc-300" title={s.current ?? undefined}>
            {s.enabled ? (s.working ? <>Looking for faces in {s.current ?? "videos"}…</> : "Waiting for videos on drives that aren't connected") : "Paused"}
          </span>
          <span className="shrink-0 tabular-nums text-zinc-500">
            {s.indexed.toLocaleString()} of {s.total.toLocaleString()} videos{eta ? ` · ${eta} left` : ""}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
          <div className="h-full bg-violet-500 transition-[width]" style={{ width: `${pct}%` }} />
        </div>
        {s.error && <div className="mt-1.5 truncate text-xs text-red-300">{s.error}</div>}
        {s.working && (
          <div className="mt-1.5 text-[11px] text-zinc-600">Closing the window keeps this going in the background; Cinedex stays in the tray until it's done.</div>
        )}
      </div>
      {s.gpu != null && (
        <span className="flex shrink-0 items-center gap-1 text-[11px] text-zinc-500" title={s.gpu ? "Running on the graphics card" : "Running on the processor"}>
          {s.gpu ? <Zap className="size-3.5" /> : <Cpu className="size-3.5" />} {s.gpu ? "GPU" : "CPU"}
        </span>
      )}
      <Button variant="ghost" onClick={() => api.facesSetEnabled(!s.enabled).catch(toastError)}>
        {s.enabled ? <Pause className="size-4" /> : <Play className="size-4" />} {s.enabled ? "Pause" : "Resume"}
      </Button>
    </div>
  );
}

export function PersonCard({ person, onClick, selected }: { person: Person; onClick?: () => void; selected?: boolean }) {
  const body = (
    <>
      <div
        className={clsx(
          "aspect-square overflow-hidden rounded-2xl bg-zinc-800 outline outline-2 outline-offset-2 transition",
          selected ? "outline-violet-500" : "outline-transparent group-hover:outline-violet-500/60",
        )}
      >
        <img src={faceUrl(person.cover)} className="size-full object-cover" draggable={false} loading="lazy" />
      </div>
      <div className="mt-2 px-0.5">
        <div className={clsx("truncate text-sm", person.name ? "text-zinc-100" : "text-zinc-400")}>{personName(person)}</div>
        <div className="text-xs text-zinc-500">
          {person.videos} video{person.videos === 1 ? "" : "s"}
        </div>
      </div>
    </>
  );
  return onClick ? (
    <button onClick={onClick} className="group text-left">
      {body}
    </button>
  ) : (
    <Link to={`/people/${person.id}`} className="group">
      {body}
    </Link>
  );
}

/** Someone found in only one video, from fewer than this many frames, is likely a passer-by. */
const MIN_FACES_ONCE = 3;

export function PeoplePage() {
  const { data: status } = useFacesStatus();
  const { data: people = [], isLoading } = useQuery({
    queryKey: ["people", status?.indexed],
    queryFn: api.listPeople,
    enabled: status?.model === "ready",
    placeholderData: (prev) => prev,
  });
  const [filter, setFilter] = useState<Filter>("main");
  const visible = people.filter((p) => !p.hidden);
  const groups: Record<Filter, Person[]> = {
    main: visible.filter((p) => p.videos > 1 || p.name),
    named: visible.filter((p) => p.name),
    once: visible.filter((p) => p.videos === 1 && !p.name && p.faces >= MIN_FACES_ONCE),
    hidden: people.filter((p) => p.hidden),
  };
  const chips: [Filter, string][] = [
    ["main", "In several videos"],
    ["named", "Named"],
    ["once", "In one video"],
    ["hidden", "Hidden"],
  ];
  const shown = groups[filter];

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding like the folder view. */}
      <div className="sticky top-0 z-20 -mx-6 mb-5 flex items-center gap-4 border-b border-zinc-800/70 bg-zinc-950/90 px-6 py-2.5 backdrop-blur">
        <div className="shrink-0">
          <h1 className="text-base font-semibold leading-tight text-zinc-100">People</h1>
          <div className="text-xs text-zinc-500">{status?.model === "ready" ? `${groups.main.length} people in more than one video` : "Faces found in your videos"}</div>
        </div>
        {status?.model === "ready" && (
          <div className="flex flex-wrap gap-1.5">
            {chips.map(([f, label]) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={clsx(
                  "rounded-full border px-2.5 py-0.5 text-xs",
                  filter === f ? "border-violet-500 bg-violet-600 text-white" : "border-zinc-700 text-zinc-400 hover:text-zinc-200",
                )}
              >
                {label} <span className="opacity-70">{groups[f].length}</span>
              </button>
            ))}
          </div>
        )}
      </div>

      {status && <FacesPanel s={status} />}

      {status?.model === "ready" && !isLoading && !shown.length && (
        <EmptyState icon={<Users className="size-10" />} title={filter === "main" ? "Nobody yet" : "No one here"}>
          {filter === "main" ? "People show up as Cinedex finds the same face in more than one video." : null}
        </EmptyState>
      )}
      <div className="grid gap-x-4 gap-y-5" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(132px, 1fr))" }}>
        {shown.map((p) => (
          <PersonCard key={p.id} person={p} />
        ))}
      </div>
    </div>
  );
}
