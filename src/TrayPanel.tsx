import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useQueryClient } from "@tanstack/react-query";
import { Pause, Play, Power, ScanSearch, SquareArrowOutUpRight, Users } from "lucide-react";
import { useEffect, type ReactNode } from "react";
import { api } from "./api";
import type { FacesStatus, VisualStatus } from "./api/types";
import { AutostartSwitch } from "./components/AutostartSwitch";
import { useFacesStatus } from "./lib/faces";
import { timeLeft, useVisualFeature, useVisualStatus } from "./lib/visual";

type Status = VisualStatus | FacesStatus;

function Job({ icon, title, s, onToggle }: { icon: ReactNode; title: string; s: Status | undefined; onToggle: (enabled: boolean) => void }) {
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
        : !s.enabled
          ? "Paused"
          : s.working
            ? (s.current ?? "Working…")
            : left > 0
              ? "Waiting for drives that aren't connected"
              : "Up to date";
  return (
    <div className="rounded-lg bg-zinc-900 px-3 py-2.5">
      <div className="flex items-center gap-2">
        <span className="text-violet-400">{icon}</span>
        <span className="text-[13px] font-medium text-zinc-100">{title}</span>
        <span className="flex-1" />
        {ready && (
          <button
            onClick={() => onToggle(!s.enabled)}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            {s.enabled ? <Pause className="size-3" /> : <Play className="size-3" />} {s.enabled ? "Pause" : "Resume"}
          </button>
        )}
      </div>
      <div className="mt-1 truncate text-xs text-zinc-400" title={s.current ?? undefined}>
        {state}
      </div>
      {ready && (
        <>
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-zinc-800">
            <div className="h-full bg-violet-500 transition-[width]" style={{ width: `${pct}%` }} />
          </div>
          <div className="mt-1 flex justify-between text-[11px] tabular-nums text-zinc-500">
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
    <div className="flex h-screen select-none flex-col gap-2 overflow-hidden border border-zinc-800 bg-zinc-950 p-3 text-zinc-100">
      <div className="flex items-center justify-between px-1">
        <span className="text-sm font-semibold">Cinedex</span>
        <span className="text-[11px] text-zinc-500">{busy ? "Indexing in the background" : "Nothing running"}</span>
      </div>
      {visualOn && <Job icon={<ScanSearch className="size-4" />} title="Visual search" s={visual} onToggle={(on) => api.visualSetEnabled(on)} />}
      <Job icon={<Users className="size-4" />} title="People" s={faces} onToggle={(on) => api.facesSetEnabled(on)} />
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
