import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import { Pause, Play, Power, ScanSearch, Square, SquareArrowOutUpRight, Users } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { api } from "./api";
import type { FacesStatus, VisualStatus } from "./api/types";
import { AutostartSwitch } from "./components/AutostartSwitch";
import { BrandMark } from "./components/ui";
import { useFacesStatus } from "./lib/faces";
import { idleIndexReason, timeLeft, useVisualFeature, useVisualStatus } from "./lib/visual";

type Status = VisualStatus | FacesStatus;

function Job({
  icon,
  title,
  s,
  onStart,
  onPause,
  onStop,
}: {
  icon: ReactNode;
  title: string;
  s: Status | undefined;
  onStart: () => void;
  onPause: () => void;
  onStop: () => void;
}) {
  if (!s) return null;
  const ready = s.model === "ready";
  const left = s.total - s.indexed;
  const pct = s.total ? (s.indexed / s.total) * 100 : 0;
  const eta = s.working ? timeLeft(left, s.secondsPerVideo) : null;
  const state =
    s.model === "missing"
      ? "Not set up"
      : s.model === "downloading"
        ? "Downloading the model…"
        : s.state === "stopped"
          ? "Stopped"
          : s.state === "paused"
            ? "Paused"
            : s.working
              ? (s.current ?? "Working…")
              : left > 0
                ? idleIndexReason(s)
                : "Up to date";
  return (
    <div className="surface-card rounded-xl border border-zinc-800/80 bg-zinc-900/75 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-violet-400">{icon}</span>
        <span className="text-[13px] font-medium text-zinc-100">{title}</span>
        <span className="flex-1" />
        {ready && (
          <div className="flex items-center gap-0.5">
            {s.state === "stopped" ? (
              <button
                onClick={onStart}
                className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
              >
                <Play className="size-3" /> Start
              </button>
            ) : (
              <>
                <button
                  onClick={s.state === "running" ? onPause : onStart}
                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  {s.state === "running" ? <Pause className="size-3" /> : <Play className="size-3" />}{" "}
                  {s.state === "running" ? "Pause" : "Resume"}
                </button>
                <button
                  onClick={onStop}
                  title="Stop indexing"
                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-zinc-400 transition-colors hover:bg-zinc-800 hover:text-zinc-100"
                >
                  <Square className="size-2.5" /> Stop
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="mt-1 truncate text-xs text-zinc-400" title={s.current ?? state}>
        {state}
      </div>
      {ready && (
        <>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
            <div className="h-full rounded-full bg-gradient-to-r from-violet-600 to-violet-400 transition-[width]" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1 flex justify-between text-xs tabular-nums text-subtle">
            <span>
              {s.indexed.toLocaleString()} of {s.total.toLocaleString()} videos
            </span>
            {eta && <span>{eta} left</span>}
          </div>
        </>
      )}
    </div>
  );
}

/** The small window that opens from the tray icon. */
export function TrayPanel() {
  const qc = useQueryClient();
  const { data: visual } = useVisualStatus();
  const visualOn = useVisualFeature();
  const { data: faces } = useFacesStatus();
  useEffect(() => {
    const un = Promise.all([
      listen<VisualStatus>("visual-status", (e) => {
        qc.setQueryData(["visual-status"], e.payload);
      }),
      listen<FacesStatus>("faces-status", (e) => {
        qc.setQueryData(["faces-status"], e.payload);
      }),
    ]);
    return () => {
      un.then((fns) => fns.forEach((f) => f()));
    };
  }, [qc]);
  const busy = !!(visual?.working || faces?.working);

  return (
    <div className="ambient-canvas flex h-screen select-none flex-col gap-2 overflow-hidden border border-zinc-800 bg-zinc-950 p-3 text-zinc-100">
      <div className="flex items-center justify-between px-1">
        <span className="flex items-center gap-2 text-sm font-semibold tracking-tight">
          <BrandMark size="sm" /> Cinedex
        </span>
        <span className="flex items-center gap-1.5 text-xs text-subtle">
          <span className={busy ? "size-2 animate-pulse rounded-full bg-violet-400" : "size-1.5 rounded-full bg-zinc-600"} />
          {busy ? "Indexing" : "Idle"}
        </span>
      </div>
      {visualOn && (
        <Job
          icon={<ScanSearch className="size-4" />}
          title="Visual search"
          s={visual}
          onStart={() => api.visualStart()}
          onPause={() => api.visualPause()}
          onStop={() => api.visualStop()}
        />
      )}
      <Job
        icon={<Users className="size-4" />}
        title="People"
        s={faces}
        onStart={() => api.facesStart()}
        onPause={() => api.facesPause()}
        onStop={() => api.facesStop()}
      />
      <div className="mt-auto px-1">
        <AutostartSwitch small label="Start with Windows to carry on indexing" />
      </div>
      <div className="flex gap-2">
        <button
          onClick={() => invoke("tray_open_main")}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-md bg-violet-600 py-1.5 text-[13px] font-medium text-white hover:bg-violet-500"
        >
          <SquareArrowOutUpRight className="size-3.5" /> Open Cinedex
        </button>
        <button
          onClick={() => invoke("tray_quit")}
          className="flex items-center gap-1.5 rounded-md border border-zinc-800 px-3 py-1.5 text-[13px] text-zinc-300 hover:bg-zinc-800"
          title={busy ? "Quit and stop indexing; it carries on next time Cinedex opens" : "Quit Cinedex"}
        >
          <Power className="size-3.5" /> Quit
        </button>
      </div>
    </div>
  );
}
