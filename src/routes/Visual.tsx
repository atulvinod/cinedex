import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Cpu, Download, Loader2, Pause, Play, ScanSearch, SearchX, Sparkles, Square, X, Zap } from "lucide-react";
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

const PROMPT_GROUPS: { label: string; prompts: string[] }[] = [
  { label: "Lighting & mood", prompts: ["a beach at sunset", "night, city lights", "neon sign in the rain", "golden hour"] },
  { label: "Places", prompts: ["snowy mountains", "a cozy kitchen", "driving down a highway", "inside a forest"] },
  { label: "People & action", prompts: ["people on a stage", "red dress", "smiling close-up", "crowd cheering"] },
];

/** Downloading the model, then the indexing progress with pause/resume. */
function IndexPanel({ s }: { s: VisualStatus }) {
  if (s.model !== "ready") {
    const pct = s.downloadTotal ? (s.downloaded / s.downloadTotal) * 100 : 0;
    return (
      <div className="surface-card mb-6 rounded-2xl border border-zinc-800/85 bg-zinc-900/55 p-6">
        <div className="flex items-start gap-4">
          <span className="flex size-12 shrink-0 items-center justify-center rounded-2xl bg-violet-500/15 text-violet-300 ring-1 ring-inset ring-violet-400/25">
            <ScanSearch className="size-6" strokeWidth={1.6} />
          </span>
          <div className="min-w-0 flex-1">
            <h2 className="text-base font-semibold text-zinc-50">Search your videos by what's in them</h2>
            <p className="mt-1.5 max-w-2xl text-[13px] leading-relaxed text-zinc-400">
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
                  <div className="h-full rounded-full bg-gradient-to-r from-violet-600 to-violet-400 transition-[width]" style={{ width: `${pct}%` }} />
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
    <div className="surface-card mb-5 flex items-center gap-4 rounded-2xl border border-zinc-800/85 bg-zinc-900/55 px-4 py-3.5">
      <div className="min-w-0 flex-1">
        <div className="mb-1.5 flex items-baseline justify-between gap-3 text-xs">
          <span className="truncate text-zinc-200" title={s.current ?? undefined}>
            {running ? (s.working ? <>Looking at {s.current ?? "videos"}…</> : idleIndexReason(s)) : "Paused"}
          </span>
          <span className="shrink-0 tabular-nums text-subtle">
            {s.indexed.toLocaleString()} of {s.total.toLocaleString()} videos{eta ? ` · ${eta} left` : ""}
          </span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-zinc-800">
          <div className="h-full rounded-full bg-gradient-to-r from-violet-600 to-violet-400 transition-[width]" style={{ width: `${pct}%` }} />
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
        <span className="flex shrink-0 items-center gap-1 rounded-full border border-zinc-800 bg-zinc-950/60 px-2.5 py-0.5 text-xs text-subtle" title={s.gpu ? `Running on ${s.gpuName ?? "the graphics card"}` : "Running on the processor"}>
          {s.gpu ? <Zap className="size-3 text-violet-400" /> : <Cpu className="size-3" />} {s.gpu ? (s.gpuName ?? "GPU") : "CPU"}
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
  const canStartIndexing =
    status?.model === "ready" &&
    (status.state === "stopped" || (status.state === "paused" && status.total - status.indexed <= 0 && !status.working));

  const startIndexing = () => {
    if (!status) return;
    const left = status.total - status.indexed;
    api
      .visualStart()
      .then(() => {
        if (left <= 0) toast("Visual indexing is on — all videos are already indexed");
      })
      .catch(toastError);
  };

  // Idle landing canvas: centered hero prompt experience when ready and no query is active yet.
  if (ready && !searching) {
    return (
      <div className="pt-5">
        {status && <IndexPanel s={status} />}
        <div className="mx-auto flex max-w-3xl flex-col items-center px-2 pb-10 pt-8 text-center">
          <div className="mb-4 flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500/20 to-violet-700/15 text-violet-300 shadow-lg shadow-violet-950/40 ring-1 ring-inset ring-violet-400/30">
            <ScanSearch className="size-7" strokeWidth={1.6} />
          </div>
          <h1 className="text-3xl font-bold tracking-tight text-zinc-50">Search by what's on screen</h1>
          <p className="mt-2 max-w-xl text-sm leading-relaxed text-zinc-400">
            Describe a place, lighting, clothing, object or mood. Cinedex jumps straight to the matching moment in your videos.
          </p>

          <form
            className="mt-6 w-full max-w-2xl"
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) navigate(`/visual?q=${encodeURIComponent(text.trim())}`);
            }}
          >
            <div className="surface-card group relative flex items-center rounded-2xl border border-zinc-700/85 bg-zinc-900/90 shadow-2xl shadow-black/45 transition-all focus-within:border-violet-500/80 focus-within:ring-4 focus-within:ring-violet-500/15">
              <ScanSearch className="pointer-events-none absolute left-4 size-5 text-violet-400" />
              <input
                ref={input}
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="Describe a scene, e.g. a beach at sunset…"
                className="w-full bg-transparent py-4 pl-12 pr-12 text-[15px] text-zinc-50 outline-none placeholder:text-subtle"
              />
              {text && (
                <button
                  type="button"
                  onClick={() => {
                    setText("");
                    input.current?.focus();
                  }}
                  aria-label="Clear"
                  className="absolute right-3 rounded-lg p-1.5 text-subtle hover:bg-zinc-800 hover:text-zinc-200"
                >
                  <X className="size-4" />
                </button>
              )}
            </div>
          </form>

          {status && (
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2 text-xs text-subtle">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-800/90 bg-zinc-900/60 px-3 py-1 tabular-nums">
                <Sparkles className="size-3.5 text-violet-400" />
                <span className="text-zinc-200">{status.indexed.toLocaleString()}</span> of {status.total.toLocaleString()} videos indexed
              </span>
              {status.gpu != null && (
                <span className="inline-flex items-center gap-1 rounded-full border border-zinc-800/90 bg-zinc-900/60 px-2.5 py-1">
                  {status.gpu ? <Zap className="size-3 text-violet-400" /> : <Cpu className="size-3" />}
                  {status.gpu ? (status.gpuName ?? "GPU") : "CPU"}
                </span>
              )}
              {canStartIndexing && (
                <button
                  type="button"
                  onClick={startIndexing}
                  className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/40 bg-violet-500/15 px-3 py-1 font-medium text-violet-200 transition-colors hover:bg-violet-500/25"
                >
                  <Play className="size-3 fill-current" /> Start indexing
                </button>
              )}
            </div>
          )}

          <div className="mt-9 grid w-full gap-3 text-left sm:grid-cols-3">
            {PROMPT_GROUPS.map((group) => (
              <div key={group.label} className="surface-card rounded-2xl border border-zinc-800/80 bg-zinc-900/45 p-4">
                <div className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">{group.label}</div>
                <div className="flex flex-wrap gap-1.5">
                  {group.prompts.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => navigate(`/visual?q=${encodeURIComponent(prompt)}`)}
                      className="rounded-full border border-zinc-700/80 bg-zinc-950/60 px-2.5 py-1 text-xs text-zinc-300 transition-all hover:border-violet-500/60 hover:bg-violet-500/15 hover:text-zinc-50"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding like the folder view. */}
      <div className="sticky top-0 z-20 -mx-6 mb-5 flex items-center gap-4 border-b border-zinc-800/70 bg-zinc-950/90 px-6 py-2.5 backdrop-blur-md">
        <div className="shrink-0">
          <h1 className="text-lg font-semibold leading-tight text-zinc-50">Visual search</h1>
          <div className="text-[13px] text-zinc-400">
            {searching ? (isFetching ? "Searching…" : `${hits.length} best matches`) : "Search by what's on screen"}
          </div>
        </div>
        {like != null ? (
          <div className="flex min-w-0 max-w-2xl flex-1 items-center gap-2 rounded-xl border border-violet-500/40 bg-violet-500/10 px-3 py-1.5 text-sm">
            <span className="shrink-0 font-medium text-violet-200">Looks like</span>
            <span className="truncate text-zinc-100" title={likeVideo?.filename}>
              {likeVideo?.filename ?? "…"}
            </span>
            <button onClick={() => navigate("/visual", { replace: true })} className="ml-auto shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" title="Clear">
              <X className="size-4" />
            </button>
          </div>
        ) : (
          <div className="relative max-w-2xl flex-1">
            <ScanSearch className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-violet-400" />
            <input
              ref={input}
              autoFocus
              value={text}
              disabled={!ready}
              onChange={(e) => setText(e.target.value)}
              placeholder="Describe a scene, e.g. a beach at sunset"
              className="w-full rounded-xl border border-zinc-700/80 bg-zinc-900 py-2 pl-9 pr-9 text-sm text-zinc-100 outline-none placeholder:text-subtle focus:border-violet-500 focus:ring-2 focus:ring-violet-500/20 disabled:opacity-50"
            />
            {isFetching ? (
              <Loader2 className="absolute right-3 top-1/2 size-4 -translate-y-1/2 animate-spin text-subtle" />
            ) : text ? (
              <button
                type="button"
                onClick={() => {
                  setText("");
                  navigate("/visual", { replace: true });
                }}
                aria-label="Clear search"
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-1 text-subtle hover:bg-zinc-800 hover:text-zinc-100"
              >
                <X className="size-3.5" />
              </button>
            ) : null}
          </div>
        )}
        <span className="flex-1" />
        {canStartIndexing && (
          <Button
            variant="default"
            onClick={startIndexing}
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
