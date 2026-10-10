import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { CheckCircle2, XCircle } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import { Button, PageHeader } from "../components/ui";
import { formatSize } from "../lib/format";
import { toastError, useUi } from "../store";

const TOOL_HELP: Record<string, string> = {
  potplayer: "Preferred player. Install with: winget install Daum.PotPlayer",
  mpv: "Alternative player. Install with: winget install mpv",
  vlc: "Fallback player. Install with: winget install VideoLAN.VLC",
  ffmpeg: "Generates thumbnails. Install with: winget install Gyan.FFmpeg",
  ffprobe: "Reads duration and resolution. Ships with ffmpeg.",
};

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="mb-6 rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-5">
      <h2 className="font-medium text-zinc-100">{title}</h2>
      {description && <p className="mt-0.5 text-sm text-zinc-500">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const { data: tools = [] } = useQuery({ queryKey: ["tools"], queryFn: api.toolStatus });
  const { data: scan } = useQuery({ queryKey: ["scan-status"], queryFn: api.scanStatus, staleTime: Infinity });
  const { data: cacheSize = 0 } = useQuery({ queryKey: ["cache-size"], queryFn: api.thumbnailCacheSize });
  const [paths, setPaths] = useState<Record<string, string>>({});

  useEffect(() => {
    if (settings) setPaths(Object.fromEntries(tools.map((t) => [t.name, settings[`${t.name}_path`] ?? ""])));
  }, [settings, tools]);

  const save = async (values: Record<string, string>) => {
    try {
      await api.setSettings(values);
      qc.invalidateQueries({ queryKey: ["settings"] });
      qc.invalidateQueries({ queryKey: ["tools"] });
    } catch (e) {
      toastError(e);
    }
  };

  const player = settings?.preferred_player || "auto";
  const threshold = Number(settings?.watched_threshold || 0.9);

  return (
    <div className="max-w-3xl">
      <PageHeader title="Settings" />

      <Section title="External tools" description="Found automatically on PATH or in their usual install folders. Override a path if needed.">
        <div className="space-y-3">
          {tools.map((t) => (
            <div key={t.name} className="grid grid-cols-[7rem_1fr] items-start gap-3">
              <div className="flex items-center gap-1.5 pt-1.5 text-sm font-medium text-zinc-200">
                {t.path ? <CheckCircle2 className="size-4 text-emerald-400" /> : <XCircle className="size-4 text-red-400" />}
                {t.name}
              </div>
              <div>
                <input
                  value={paths[t.name] ?? ""}
                  onChange={(e) => setPaths({ ...paths, [t.name]: e.target.value })}
                  onBlur={() => (paths[t.name] ?? "") !== (settings?.[`${t.name}_path`] ?? "") && save({ [`${t.name}_path`]: paths[t.name] ?? "" })}
                  placeholder={t.path ?? `Path to ${t.name}.exe`}
                  className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 font-mono text-xs outline-none placeholder:text-zinc-600 focus:border-violet-500"
                />
                <div className={clsx("mt-1 text-xs", t.path ? "text-zinc-600" : "text-amber-400/80")}>
                  {t.path ? `Using ${t.path}` : `Not found. ${TOOL_HELP[t.name]}`}
                </div>
              </div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Playback" description="Videos open in an external player. Progress is tracked while it's open.">
        <div className="mb-5 flex items-center gap-2">
          <span className="w-40 text-sm text-zinc-300">Preferred player</span>
          {[
            ["auto", "Auto (PotPlayer, then VLC)"],
            ["potplayer", "PotPlayer"],
            ["vlc", "VLC"],
            ["mpv", "mpv"],
          ].map(([v, label]) => (
            <button
              key={v}
              onClick={() => save({ preferred_player: v })}
              className={clsx(
                "rounded-md border px-3 py-1 text-sm",
                player === v ? "border-violet-500 bg-violet-600/20 text-violet-100" : "border-zinc-700 text-zinc-400 hover:text-zinc-200",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <span className="w-40 text-sm text-zinc-300">Mark watched after</span>
          <input
            type="range"
            min={50}
            max={100}
            step={5}
            value={Math.round(threshold * 100)}
            onChange={(e) => save({ watched_threshold: String(Number(e.target.value) / 100) })}
            className="w-48 accent-violet-500"
          />
          <span className="text-sm tabular-nums text-zinc-400">{Math.round(threshold * 100)}%</span>
        </div>
      </Section>

      <Section
        title="Library scan"
        description="Favorite folders and all their subfolders are indexed in the background at startup and when you add them, so search and labels cover videos you haven't opened yet."
      >
        <div className="flex items-center justify-between gap-4">
          <span className="text-sm text-zinc-400">
            {scan?.active
              ? `Scanning ${scan.root ?? ""} — ${scan.videosFound} videos so far`
              : scan?.root
                ? `Last scan found ${scan.videosFound} videos (${scan.newVideos} new)`
                : "No scan has run yet this session."}
          </span>
          <Button
            onClick={async () => {
              try {
                const n = await api.scanFavorites();
                toast(n ? `Scanning ${n} favorite folder${n === 1 ? "" : "s"}…` : "No favorite folders to scan. Star a folder first.");
              } catch (e) {
                toastError(e);
              }
            }}
          >
            Scan favorites now
          </Button>
        </div>
      </Section>

      <Section title="Thumbnail cache">
        <div className="flex items-center justify-between">
          <span className="text-sm text-zinc-400">{formatSize(cacheSize)} used</span>
          <Button
            onClick={async () => {
              try {
                await api.clearThumbnailCache();
                qc.invalidateQueries();
                toast("Thumbnail cache cleared. Thumbnails regenerate as you browse.");
              } catch (e) {
                toastError(e);
              }
            }}
          >
            Clear cache
          </Button>
        </div>
      </Section>
    </div>
  );
}
