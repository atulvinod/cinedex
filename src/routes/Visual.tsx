import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Cpu, Download, Loader2, Pause, Play, ScanSearch, SearchX, Square, X, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import type { VisualStatus } from "../api/types";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { VideoGridSkeleton } from "../components/Skeleton";
import { Button, EmptyState } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { formatSize } from "../lib/format";
import { fromHit, idleIndexReason, timeLeft, useVisualFeature, useVisualStatus } from "../lib/visual";
import { toastError, useUi } from "../store";

const EXAMPLES = ["a beach at sunset", "night, city lights", "snow", "a kitchen", "people on a stage", "red dress"];

/** Downloading the model, then the indexing progress with pause/resume. */
function IndexPanel({ s }: { s: VisualStatus }) {
  if (s.model !== "ready") {
    const pct = s.downloadTotal ? (s.downloaded / s.downloadTotal) * 100 : 0;
    return (
      <div className="mb-6 rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-5">
        <div className="flex items-start gap-4">
          <ScanSearch className="mt-0.5 size-8 shrink-0 text-violet-400" strokeWidth={1.5} />
          <div className="min-w-0 flex-1">
            <h2 className="text-[15px] font-semibold text-zinc-100">Search your videos by what's in them</h2>
            <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-zinc-400">
              Describe a scene and Cinedex finds the videos, and the moment, that look like it. It uses an AI model that runs
              entirely on this PC: no frame or file name ever leaves it. The model is a one-time download of{" "}
              {formatSize(s.downloadTotal || 600_000_000)}; then Cinedex looks at 8 frames of every video in the background.
            </p>
            {s.model === "downloading" ? (
              <div className="mt-4 max-w-md">
                <div className="mb-1.5 flex justify-between text-xs text-zinc-400">
                  <span>Downloading the model…</span>
                  <span className="tabular-nums">
                    {formatSize(s.downloaded)} / {formatSize(s.downloadTotal)}
                  </span>
                </div>
                <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
                  <div className="h-full bg-violet-500 transition-[width]" style={{ width: `${pct}%` }} />
                </div>
                <button onClick={() => api.visualCancelDownload().catch(toastError)} className="mt-2 text-xs text-subtle hover:text-zinc-300">
                  Cancel
                </button>
              </div>
            ) : (
              <Button variant="primary" className="mt-4" onClick={() => api.visualDownloadModel().catch(toastError)}>
                <Download className="size-4" /> Download the model and start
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
            {running ? (s.working ? <>Looking at {s.current ?? "videos"}…</> : idleIndexReason(s)) : "Paused"}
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
      </div>
      {s.gpu != null && (
        <span className="flex shrink-0 items-center gap-1 text-xs text-subtle" title={s.gpu ? `Running on ${s.gpuName ?? "the graphics card"}` : "Running on the processor"}>
          {s.gpu ? <Zap className="size-3.5" /> : <Cpu className="size-3.5" />} {s.gpu ? (s.gpuName ?? "GPU") : "CPU"}
        </span>
      )}
      <div className="flex shrink-0 items-center gap-1">
        <Button variant="ghost" onClick={() => (running ? api.visualPause() : api.visualStart()).catch(toastError)}>
          {running ? <Pause className="size-4" /> : <Play className="size-4" />} {running ? "Pause" : "Resume"}
        </Button>
        <Button variant="ghost" onClick={() => api.visualStop().catch(toastError)} title="Stop indexing and unload the AI model">
          <Square className="size-3.5" /> Stop
        </Button>
      </div>
    </div>
  );
}

export function VisualPage() {
  const visualOn = useVisualFeature();
  if (!visualOn) {
    return (
      <div className="pt-5">
        <EmptyState icon={<ScanSearch className="size-10" />} title="Visual search is turned off">
          Turn it on again in <Link to="/settings#features" className="text-violet-300 hover:text-violet-200">Settings</Link>.
        </EmptyState>
      </div>
    );
  }
  return <VisualSearch />;
}

function VisualSearch() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const toast = useUi((s) => s.toast);
  const q = params.get("q") ?? "";
  const like = Number(params.get("like")) || null;
  const { data: status } = useVisualStatus();
  const ready = status?.model === "ready";
  const [text, setText] = useState(q);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => setText(q), [q]);

  // Typing searches after a short pause; the URL keeps the query for Back.
  useEffect(() => {
    const next = text.trim();
    if (next === q || (!next && like)) return;
    const t = window.setTimeout(() => navigate(next ? `/visual?q=${encodeURIComponent(next)}` : "/visual", { replace: true }), 400);
    return () => window.clearTimeout(t);
  }, [text, q, like, navigate]);

  const { data: likeVideo } = useQuery({ queryKey: ["video", like], queryFn: () => api.getVideo(like!), enabled: like != null });
  const { data: hits = [], isFetching, error } = useQuery({
    queryKey: ["visual", q, like],
    queryFn: () => (like != null ? api.visualSimilar(like) : api.visualSearch(q)),
    enabled: ready && (!!q.trim() || like != null),
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  });
  const searching = ready && (!!q.trim() || like != null);

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding like the folder view. */}
      <div className="sticky top-0 z-20 -mx-6 mb-5 flex items-center gap-4 border-b border-zinc-800/70 bg-zinc-950/90 px-6 py-2.5 backdrop-blur">
        <div className="shrink-0">
          <h1 className="text-lg font-semibold leading-tight text-zinc-50">Visual search</h1>
          <div className="text-[13px] text-zinc-400">
            {searching ? (isFetching ? "Searching…" : `${hits.length} best matches`) : "Search by what's on screen"}
          </div>
        </div>
        {like != null ? (
          <div className="flex min-w-0 max-w-2xl flex-1 items-center gap-2 rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-sm">
            <span className="shrink-0 text-violet-200">Looks like</span>
            <span className="truncate text-zinc-100" title={likeVideo?.filename}>
              {likeVideo?.filename ?? "…"}
            </span>
            <button onClick={() => navigate("/visual", { replace: true })} className="ml-auto shrink-0 text-zinc-400 hover:text-zinc-100" title="Clear">
              <X className="size-4" />
            </button>
          </div>
        ) : (
          <div className="relative max-w-2xl flex-1">
            <ScanSearch className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-violet-400" />
            <input
              ref={input}
              autoFocus
              value={text}
              disabled={!ready}
              onChange={(e) => setText(e.target.value)}
              placeholder="Describe a scene, e.g. a beach at sunset"
              className="w-full rounded-lg border border-zinc-700 bg-zinc-900 py-2 pl-9 pr-8 text-sm text-zinc-100 outline-none placeholder:text-subtle focus:border-violet-500 disabled:opacity-50"
            />
            {isFetching && <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-subtle" />}
          </div>
        )}
        <span className="flex-1" />
        {status?.model === "ready" &&
          (status.state === "stopped" || (status.state === "paused" && status.total - status.indexed <= 0 && !status.working)) && (
            <Button
              variant="default"
              onClick={() => {
                const left = status.total - status.indexed;
                api
                  .visualStart()
                  .then(() => {
                    if (left <= 0) toast("Visual indexing is on — all videos are already indexed");
                  })
                  .catch(toastError);
              }}
              title={
                status.total - status.indexed > 0
                  ? `Start visual indexing (${(status.total - status.indexed).toLocaleString()} videos left)`
                  : "Start visual indexing"
              }
            >
              <Play className="size-3.5" /> Start indexing
            </Button>
          )}
        {hits.length > 0 && <CardSizeSlider />}
      </div>

      {status && <IndexPanel s={status} />}

      {ready && !searching && (
        <div className="mb-6">
          <p className="mb-2 text-[13px] text-zinc-400">
            Describe what you're looking for: a place, objects, colours, clothing, the time of day. Results show the moment that matches
            best; play starts there. Try:
          </p>
          <div className="flex flex-wrap gap-1.5">
            {EXAMPLES.map((e) => (
              <button
                key={e}
                onClick={() => navigate(`/visual?q=${encodeURIComponent(e)}`)}
                className="rounded-full border border-zinc-700 px-2.5 py-0.5 text-xs text-zinc-300 hover:border-violet-500 hover:text-white"
              >
                {e}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && <EmptyState icon={<SearchX className="size-10" />} title={String(error)} />}
      {searching && isFetching && !hits.length && <VideoGridSkeleton layout="grid" />}
      {searching && !isFetching && !error && !hits.length && (
        <EmptyState icon={<SearchX className="size-10" />} title="Nothing indexed yet">
          Results appear as Cinedex works through your videos.
        </EmptyState>
      )}
      {searching && hits.length > 0 && <VideoGrid layout="grid" showLocation items={hits.map(fromHit)} />}
    </div>
  );
}
