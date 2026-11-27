import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  ArchiveRestore,
  Check,
  CheckCircle2,
  DatabaseBackup,
  FolderOpen,
  HardDrive,
  Loader2,
  Monitor,
  Palette,
  Play,
  Sparkles,
  Wrench,
  XCircle,
} from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { api } from "../api";
import type { BackupSummary } from "../api/types";
import { AutostartSwitch } from "../components/AutostartSwitch";
import { Button, Modal, PageHeader } from "../components/ui";
import { formatSize } from "../lib/format";
import { ACCENT_THEMES, toastError, useUi } from "../store";

const TOOL_HELP: Record<string, string> = {
  potplayer: "Preferred player. Install with: winget install Daum.PotPlayer",
  mpv: "Alternative player. Install with: winget install mpv",
  vlc: "Fallback player. Install with: winget install VideoLAN.VLC",
  ffmpeg: "Generates thumbnails. Install with: winget install Gyan.FFmpeg",
  ffprobe: "Reads duration and resolution. Ships with ffmpeg.",
};

const NAV_ITEMS = [
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "playback", label: "Playback", icon: Play },
  { id: "tools", label: "External tools", icon: Wrench },
  { id: "features", label: "Indexing & features", icon: Sparkles },
  { id: "windows", label: "Windows integration", icon: Monitor },
  { id: "backup", label: "Backup & storage", icon: DatabaseBackup },
] as const;

function Section({ id, title, description, children }: { id?: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} className="surface-card mb-6 scroll-mt-5 rounded-2xl border border-zinc-800/85 bg-zinc-900/50 p-5">
      <h2 className="font-semibold text-zinc-100">{title}</h2>
      {description && <p className="mt-0.5 text-sm text-subtle">{description}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

const BACKUP_FILTERS = [{ name: "Cinedex backup", extensions: ["db"] }];
const EXE_FILTERS = [{ name: "Executable", extensions: ["exe"] }];

function describe(s: BackupSummary): string {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  return [
    n(s.videos, "video"),
    `${n(s.labels, "label")} on ${n(s.labelled, "video")}`,
    n(s.history, "history entry", "history entries"),
    n(s.watchlist, "watchlist item"),
    n(s.favorites, "favorite"),
  ].join(", ");
}

const longDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "an unknown date";

/** Back up / restore the library database, plus the weekly automatic backups. */
function BackupSection() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const { data: status } = useQuery({ queryKey: ["backup-status"], queryFn: api.backupStatus });
  const [pending, setPending] = useState<{ path: string; summary: BackupSummary } | null>(null);
  const [busy, setBusy] = useState(false);

  const backUp = async () => {
    try {
      const stamp = new Date().toISOString().slice(0, 10);
      const path = await save({ defaultPath: `Cinedex backup ${stamp}.db`, filters: BACKUP_FILTERS });
      if (!path) return;
      const summary = await api.createBackup(path);
      toast(`Backed up ${describe(summary)}`);
    } catch (e) {
      toastError(e);
    }
  };

  const chooseRestore = async () => {
    try {
      const path = await open({ multiple: false, directory: false, filters: BACKUP_FILTERS });
      if (typeof path !== "string") return;
      setPending({ path, summary: await api.inspectBackup(path) });
    } catch (e) {
      toastError(e);
    }
  };

  const restore = async () => {
    if (!pending) return;
    setBusy(true);
    try {
      const r = await api.restoreBackup(pending.path);
      qc.invalidateQueries();
      toast(`Restored ${describe(r.summary)}. Your previous library was saved to the backups folder.`);
      setPending(null);
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Section
      id="backup"
      title="Library backup"
      description="Saves your labels, watch history, resume points, watchlist, favorites and settings to a single file. Thumbnails aren't included; they regenerate."
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" onClick={backUp}>
          <DatabaseBackup className="size-4" /> Back up now…
        </Button>
        <Button onClick={chooseRestore}>
          <ArchiveRestore className="size-4" /> Restore from backup…
        </Button>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-zinc-800/80 bg-zinc-950/45 px-3.5 py-2.5">
        <span className="text-sm text-zinc-400">
          Automatic weekly backups:{" "}
          {status?.lastAuto ? (
            <>
              last on <span className="text-zinc-200">{longDate(status.lastAuto)}</span> · {status.autoCount} of {status.keep} kept
            </>
          ) : (
            "none yet. The first is made the next time Cinedex starts."
          )}
        </span>
        {status && (
          <Button variant="ghost" onClick={() => api.openInExplorer(status.dir).catch(toastError)}>
            <FolderOpen className="size-4" /> Open backups folder
          </Button>
        )}
      </div>
      {pending && (
        <Modal title="Restore this backup?" onClose={() => !busy && setPending(null)}>
          <div className="truncate text-xs text-subtle" title={pending.path}>
            {pending.path}
          </div>
          <p className="mt-3 text-sm text-zinc-200">
            Saved {longDate(pending.summary.created)} with {describe(pending.summary)}.
          </p>
          <p className="mt-2 text-sm text-zinc-400">
            Your current labels, history, watchlist, favorites and settings will be replaced by the backup's. A copy of your
            current library is saved to the backups folder first, so you can undo this by restoring that copy.
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setPending(null)} disabled={busy}>
              Cancel
            </Button>
            <Button variant="danger" onClick={restore} disabled={busy}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : <ArchiveRestore className="size-4" />} Restore
            </Button>
          </div>
        </Modal>
      )}
    </Section>
  );
}

function ShellMenuSwitch() {
  const qc = useQueryClient();
  const { data: on = false } = useQuery({ queryKey: ["shell-menu"], queryFn: api.getShellMenu, staleTime: Infinity });
  const toggle = () => api.setShellMenu(!on).then(() => qc.invalidateQueries({ queryKey: ["shell-menu"] }), toastError);
  return (
    <button role="switch" aria-checked={on} onClick={toggle} className="flex items-center gap-2.5 text-left">
      <span className={clsx("relative h-5 w-9 shrink-0 rounded-full transition-colors", on ? "bg-violet-600" : "bg-zinc-700")}>
        <span className={clsx("absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left]", on ? "left-[18px]" : "left-0.5")} />
      </span>
      <span className="text-sm text-zinc-200">Add to watchlist from Explorer's right-click menu</span>
    </button>
  );
}

export function SettingsPage() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const accent = useUi((s) => s.accent);
  const setAccent = useUi((s) => s.setAccent);
  const { data: settings } = useQuery({ queryKey: ["settings"], queryFn: api.getSettings });
  const { data: tools = [] } = useQuery({ queryKey: ["tools"], queryFn: api.toolStatus });
  const { data: scan } = useQuery({ queryKey: ["scan-status"], queryFn: api.scanStatus, staleTime: Infinity });
  const { data: cacheSize = 0 } = useQuery({ queryKey: ["cache-size"], queryFn: api.thumbnailCacheSize });
  const [paths, setPaths] = useState<Record<string, string>>({});
  const [activeNav, setActiveNav] = useState<string>("appearance");
  const loc = useLocation();

  // "Backup" in the sidebar links to #backup; Visual search links to #features.
  useEffect(() => {
    if (!loc.hash) return;
    const id = loc.hash.slice(1);
    setActiveNav(id);
    const t = setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth" }), 100);
    return () => clearTimeout(t);
  }, [loc.key, loc.hash]);

  useEffect(() => {
    if (settings) setPaths(Object.fromEntries(tools.map((t) => [t.name, settings[`${t.name}_path`] ?? ""])));
  }, [settings, tools]);

  const saveSetting = async (values: Record<string, string>) => {
    try {
      await api.setSettings(values);
      qc.invalidateQueries({ queryKey: ["settings"] });
      qc.invalidateQueries({ queryKey: ["tools"] });
    } catch (e) {
      toastError(e);
    }
  };

  const browseTool = async (name: string) => {
    try {
      const picked = await open({ multiple: false, directory: false, filters: EXE_FILTERS });
      if (typeof picked !== "string") return;
      setPaths((p) => ({ ...p, [name]: picked }));
      await saveSetting({ [`${name}_path`]: picked });
    } catch (e) {
      toastError(e);
    }
  };

  const jumpTo = (id: string) => {
    setActiveNav(id);
    document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const player = settings?.preferred_player || "auto";
  const visualOn = settings?.visual_search !== "off";
  const threshold = Number(settings?.watched_threshold || 0.9);

  return (
    <div className="max-w-5xl">
      <PageHeader title="Settings" subtitle="Customize appearance, external players, indexing and library backups" />

      <div className="flex items-start gap-7">
        {/* Sticky category rail on desktop */}
        <aside className="sticky top-5 hidden w-52 shrink-0 lg:block">
          <nav aria-label="Settings sections" className="surface-card space-y-0.5 rounded-2xl border border-zinc-800/80 bg-zinc-900/45 p-2">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const active = activeNav === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => jumpTo(id)}
                  className={clsx(
                    "relative flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13px] transition-colors",
                    active
                      ? "bg-zinc-800/90 font-medium text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
                      : "text-zinc-400 hover:bg-zinc-800/50 hover:text-zinc-200",
                  )}
                >
                  {active && <span className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-violet-400" />}
                  <Icon className={clsx("size-4 shrink-0", active ? "text-violet-400" : "text-subtle")} />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </nav>
        </aside>

        <div className="min-w-0 flex-1">
          <Section id="appearance" title="Appearance" description="Pick an accent colour for buttons, progress bars, highlights and charts.">
            <div className="flex flex-wrap gap-2">
              {ACCENT_THEMES.map((t) => {
                const active = accent === t.id;
                return (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setAccent(t.id)}
                    className={clsx(
                      "flex items-center gap-2 rounded-xl border px-3 py-2 text-sm font-medium transition-all",
                      active
                        ? "border-violet-500/70 bg-violet-500/15 text-zinc-50 ring-1 ring-inset ring-violet-400/25"
                        : "border-zinc-800 bg-zinc-950/50 text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800/70 hover:text-zinc-100",
                    )}
                  >
                    <span
                      className="flex size-4 items-center justify-center rounded-full ring-1 ring-white/25"
                      style={{ backgroundColor: t.swatch }}
                    >
                      {active && <Check className="size-2.5 text-white" strokeWidth={3} />}
                    </span>
                    {t.label}
                  </button>
                );
              })}
            </div>
          </Section>

          <Section id="playback" title="Playback" description="Videos open in an external player. Progress is tracked while it's open.">
            <div className="mb-5 flex flex-wrap items-center gap-2">
              <span className="w-36 shrink-0 text-sm text-zinc-300">Preferred player</span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  ["auto", "Auto (PotPlayer, then VLC)"],
                  ["potplayer", "PotPlayer"],
                  ["vlc", "VLC"],
                  ["mpv", "mpv"],
                ].map(([v, label]) => (
                  <button
                    key={v}
                    onClick={() => saveSetting({ preferred_player: v })}
                    className={clsx(
                      "rounded-lg border px-3 py-1.5 text-sm transition-colors",
                      player === v
                        ? "border-violet-500/70 bg-violet-600/20 font-medium text-violet-100"
                        : "border-zinc-800 bg-zinc-950/40 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200",
                    )}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="w-36 shrink-0 text-sm text-zinc-300">Mark watched after</span>
              <input
                type="range"
                min={50}
                max={100}
                step={5}
                value={Math.round(threshold * 100)}
                onChange={(e) => saveSetting({ watched_threshold: String(Number(e.target.value) / 100) })}
                className="w-48"
              />
              <span className="rounded-md bg-zinc-800/80 px-2 py-0.5 text-xs font-semibold tabular-nums text-zinc-200">
                {Math.round(threshold * 100)}%
              </span>
            </div>
          </Section>

          <Section id="tools" title="External tools" description="Found automatically on PATH or in their usual install folders. Override a path if needed.">
            <div className="space-y-3.5">
              {tools.map((t) => (
                <div key={t.name} className="grid grid-cols-1 items-start gap-2 sm:grid-cols-[8rem_1fr] sm:gap-3">
                  <div className="flex items-center gap-2 pt-1.5">
                    {t.path ? <CheckCircle2 className="size-4 shrink-0 text-emerald-400" /> : <XCircle className="size-4 shrink-0 text-amber-400" />}
                    <span className="text-sm font-medium text-zinc-100">{t.name}</span>
                  </div>
                  <div>
                    <div className="flex items-center gap-1.5">
                      <input
                        value={paths[t.name] ?? ""}
                        onChange={(e) => setPaths({ ...paths, [t.name]: e.target.value })}
                        onBlur={() => (paths[t.name] ?? "") !== (settings?.[`${t.name}_path`] ?? "") && saveSetting({ [`${t.name}_path`]: paths[t.name] ?? "" })}
                        placeholder={t.path ?? `Path to ${t.name}.exe`}
                        className="min-w-0 flex-1 rounded-lg border border-zinc-800 bg-zinc-950/80 px-2.5 py-1.5 font-mono text-xs text-zinc-200 outline-none placeholder:text-subtle focus:border-violet-500"
                      />
                      <Button variant="default" className="px-2.5 py-1.5 text-xs" onClick={() => browseTool(t.name)} title={`Browse for ${t.name}.exe`}>
                        <FolderOpen className="size-3.5" /> Browse…
                      </Button>
                    </div>
                    <div className={clsx("mt-1 text-xs", t.path ? "text-subtle" : "text-amber-300/90")}>
                      {t.path ? `Detected: ${t.path}` : `Not found. ${TOOL_HELP[t.name]}`}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </Section>

          <Section id="features" title="Features & indexing" description="Turn off features you don't use, or trigger a manual rescan of pinned folders.">
            <button
              role="switch"
              aria-checked={visualOn}
              onClick={async () => {
                try {
                  const on = !visualOn;
                  await api.setSettings({ visual_search: on ? "on" : "off" });
                  // Off also pauses its indexing; on picks up where it left off.
                  await api.visualSetEnabled(on);
                  qc.invalidateQueries({ queryKey: ["settings"] });
                } catch (e) {
                  toastError(e);
                }
              }}
              className="flex items-start gap-3 text-left"
            >
              <span className={clsx("relative mt-0.5 h-5 w-9 shrink-0 rounded-full transition-colors", visualOn ? "bg-violet-600" : "bg-zinc-700")}>
                <span className={clsx("absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left]", visualOn ? "left-[18px]" : "left-0.5")} />
              </span>
              <span>
                <span className="block text-sm font-medium text-zinc-200">Visual search</span>
                <span className="block text-xs leading-relaxed text-subtle">
                  Search videos by what's on screen, and "Looks like this" in the details panel. Off hides it and pauses its indexing; what's
                  already indexed is kept, so turning it back on is instant.
                </span>
              </span>
            </button>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-4 border-t border-zinc-800/80 pt-4">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-zinc-200">Library scan</div>
                <div className="mt-0.5 text-xs text-subtle">
                  {scan?.active
                    ? `Scanning ${scan.root ?? ""} — ${scan.videosFound} videos so far`
                    : scan?.root
                      ? `Last scan found ${scan.videosFound} videos (${scan.newVideos} new)`
                      : "Pinned folders are scanned automatically at startup."}
                </div>
              </div>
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

          <Section id="windows" title="Windows integration" description="Explorer right-click watchlist actions and background tray indexing.">
            <div className="space-y-5">
              <div>
                <ShellMenuSwitch />
                <p className="mt-2 pl-11 text-xs leading-relaxed text-subtle">
                  Adds <span className="text-zinc-300">Add to Cinedex watchlist</span> to Explorer's right-click menu for folders and video files
                  (on Windows 11 under <span className="text-zinc-300">Show more options</span> or Shift + right-click).
                </p>
              </div>
              <div className="border-t border-zinc-800/80 pt-4">
                <AutostartSwitch label="Start with Windows to carry on indexing" />
                <p className="mt-2 pl-11 text-xs leading-relaxed text-subtle">
                  Opens quietly in the tray at sign-in, rescans favorite folders, indexes anything new, and exits once finished.
                </p>
              </div>
            </div>
          </Section>

          <BackupSection />

          <Section title="Thumbnail cache" description="Generated thumbnails and preview frames stored on this PC.">
            <div className="flex items-center justify-between gap-4">
              <span className="inline-flex items-center gap-2 text-sm text-zinc-300">
                <HardDrive className="size-4 text-subtle" />
                <span className="font-medium tabular-nums text-zinc-100">{formatSize(cacheSize)}</span> used
              </span>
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
      </div>
    </div>
  );
}
