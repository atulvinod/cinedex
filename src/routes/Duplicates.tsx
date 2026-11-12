import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Copy, Film, FolderOpen, HardDrive, Loader2, Play, ScanSearch, Sparkles, Trash2, X } from "lucide-react";
import { useState, type ReactNode } from "react";
import { api } from "../api";
import type { DuplicateGroup, LibraryVideo, SimilarGroup } from "../api/types";
import { parentFolder } from "../components/Sidebar";
import { Skeleton } from "../components/Skeleton";
import { TagChip } from "../components/TagPicker";
import { Button, EmptyState, Modal, PageHeader, Popover } from "../components/ui";
import { playItem } from "../components/VideoGrid";
import { formatDuration, formatSize, fromLibrary, resolutionLabel, thumbSrc } from "../lib/format";
import { toastError, useUi } from "../store";

const dateOf = (secs: number | null) => (secs ? new Date(secs * 1000).toLocaleDateString() : "unknown date");

/** The copy kept by default: the one Cinedex plays (most recently opened), else the first on disk. */
function defaultKeep(g: DuplicateGroup): string {
  const present = g.copies.filter((c) => c.exists);
  return present.find((c) => c.path === g.video.path)?.path ?? present[0].path;
}

function ScanDriveButton() {
  const toast = useUi((s) => s.toast);
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives });
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  return (
    <>
      <Button
        variant="ghost"
        title="Index every video on a drive in the background, so its duplicates can be found"
        onClick={(e) => {
          const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
          setAnchor({ x: r.left, y: r.bottom + 4 });
        }}
      >
        <ScanSearch className="size-4" /> Scan a drive
      </Button>
      {anchor && (
        <Popover x={anchor.x} y={anchor.y} onClose={() => setAnchor(null)} className="w-56 py-1 text-sm">
          {drives.map((d) => (
            <button
              key={d.path}
              onClick={() => {
                setAnchor(null);
                api
                  .scanFolder(d.path)
                  .then(() => toast(`Scanning ${d.label} (${d.path.slice(0, 2)}) in the background. Check back when it's done.`), toastError);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-800"
            >
              <HardDrive className="size-4 text-subtle" />
              <span className="flex-1 truncate">{d.label}</span>
              <span className="text-xs text-subtle">{d.path.slice(0, 2)}</span>
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

function RecycleDialog({
  paths,
  note = "They go to the Recycle Bin. The copy you're keeping stays, along with its labels, history and watchlist entry.",
  before,
  onDone,
  onClose,
}: {
  paths: string[];
  note?: ReactNode;
  /** Runs first; the files are only recycled if it succeeds. */
  before?: () => Promise<void>;
  onDone: () => void;
  onClose: () => void;
}) {
  const toast = useUi((s) => s.toast);
  const [withSubs, setWithSubs] = useState(true);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      await before?.();
      const r = await api.deleteFiles(paths, withSubs);
      const subs = r.subtitlesDeleted ? ` and ${r.subtitlesDeleted} subtitle${r.subtitlesDeleted === 1 ? "" : "s"}` : "";
      const moved = `Moved ${r.deleted} extra cop${r.deleted === 1 ? "y" : "ies"}${subs} to the Recycle Bin`;
      if (r.failed.length) toast(`${moved}. Couldn't delete ${r.failed.join(", ")} (open in another program?)`, "error");
      else toast(moved);
      onDone();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={`Recycle ${paths.length} extra cop${paths.length === 1 ? "y" : "ies"}?`} onClose={() => !busy && onClose()}>
      <ul className="max-h-48 space-y-1 overflow-y-auto text-xs text-zinc-400">
        {paths.map((p) => (
          <li key={p} className="truncate" title={p}>
            {p}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-zinc-400">{note}</p>
      <label className="mt-3 flex items-center gap-2 text-sm text-zinc-300">
        <input type="checkbox" checked={withSubs} onChange={(e) => setWithSubs(e.target.checked)} className="accent-violet-500" />
        Also recycle their matching subtitles
      </label>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="danger" onClick={run} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Move to Recycle Bin
        </Button>
      </div>
    </Modal>
  );
}

function GroupCard({
  group,
  keep,
  onKeep,
  onRecycle,
}: {
  group: DuplicateGroup;
  keep: string;
  onKeep: (path: string) => void;
  onRecycle: (paths: string[]) => void;
}) {
  const v = group.video;
  const src = thumbSrc(v);
  const extras = group.copies.filter((c) => c.exists && c.path !== keep).map((c) => c.path);
  const res = resolutionLabel(v.width, v.height);
  return (
    <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4">
      <div className="flex gap-4">
        <div className="relative aspect-video w-44 shrink-0 overflow-hidden rounded-md bg-gradient-to-br from-zinc-800 to-zinc-900">
          {src ? (
            <img src={src} className="size-full object-cover" draggable={false} loading="lazy" />
          ) : (
            <div className="flex size-full items-center justify-center text-subtle">
              <Film className="size-7" strokeWidth={1.5} />
            </div>
          )}
          {v.durationS != null && (
            <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 py-px text-xs font-medium tabular-nums text-zinc-100">
              {formatDuration(v.durationS)}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-zinc-100" title={v.filename}>
            {v.filename}
          </div>
          <div className="mt-0.5 text-xs text-subtle">
            {formatSize(v.size)} each{res ? ` · ${res}` : ""} · {group.copies.filter((c) => c.exists).length} copies ·{" "}
            <span className="text-amber-300/90">{formatSize(group.reclaimable)} reclaimable</span>
          </div>
          {v.tags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {v.tags.map((t) => (
                <TagChip key={t.id} tag={t} small />
              ))}
            </div>
          )}
        </div>
        <div className="shrink-0 self-start">
          <Button variant="danger" disabled={!extras.length} onClick={() => onRecycle(extras)}>
            <Trash2 className="size-4" /> Recycle {extras.length} other cop{extras.length === 1 ? "y" : "ies"}
          </Button>
        </div>
      </div>

      <ul className="mt-3 divide-y divide-zinc-800/70 overflow-hidden rounded-lg border border-zinc-800/70">
        {group.copies.map((c) => {
          const kept = c.path === keep;
          return (
            <li
              key={c.path}
              className={clsx("flex items-center gap-3 px-3 py-2 text-sm", kept ? "bg-emerald-500/10" : "", !c.exists && "opacity-50")}
            >
              <label className={clsx("flex w-16 shrink-0 items-center gap-1.5 text-xs", c.exists ? "cursor-pointer" : "invisible")}>
                <input type="radio" checked={kept} onChange={() => onKeep(c.path)} className="accent-emerald-500" />
                <span className={kept ? "text-emerald-300" : "text-subtle"}>Keep</span>
              </label>
              <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-px text-xs font-medium text-zinc-300">{c.path.slice(0, 2)}</span>
              <div className="min-w-0 flex-1" title={c.path}>
                <div className="truncate text-zinc-200">{c.path.slice(c.path.lastIndexOf("\\") + 1)}</div>
                <div className="truncate text-xs text-subtle">{parentFolder(c.path)}</div>
              </div>
              <span className="shrink-0 text-xs text-subtle">
                {c.exists ? `added ${dateOf(c.created)}` : c.driveOffline ? "drive not connected" : "missing"}
              </span>
              {c.exists && (
                <div className="flex shrink-0 gap-0.5">
                  <button
                    onClick={() => playItem({ ...fromLibrary(v), path: c.path })}
                    className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    title="Play this copy"
                  >
                    <Play className="size-3.5" />
                  </button>
                  <button
                    onClick={() => api.revealInExplorer(c.path).catch(toastError)}
                    className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    title="Show in Explorer"
                  >
                    <FolderOpen className="size-3.5" />
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const driveOf = (v: LibraryVideo) => (v.path ?? "").slice(0, 2).toUpperCase();

function SimilarCard({
  group,
  keep,
  onKeep,
  onRecycle,
  onDismiss,
}: {
  group: SimilarGroup;
  keep: number;
  onKeep: (id: number) => void;
  onRecycle: (others: LibraryVideo[]) => void;
  onDismiss: () => void;
}) {
  const others = group.videos.filter((v) => v.id !== keep);
  const drives = [...new Set(group.videos.map(driveOf))];
  return (
    <section className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4">
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <div className="text-sm text-zinc-300">
            {group.videos.length} versions, {formatDuration(group.videos[0].durationS)} long
            {group.crossDrive && (
              <span className="ml-2 rounded bg-sky-500/15 px-1.5 py-px text-xs font-medium text-sky-300">on {drives.join(" and ")}</span>
            )}
          </div>
          <div className="mt-0.5 text-xs text-subtle">
            Same length, similar names ·{" "}
            <span className="text-amber-300/90">{formatSize(group.reclaimable)} reclaimable</span>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button variant="ghost" onClick={onDismiss} title="They're different videos; stop suggesting them">
            <X className="size-4" /> Not duplicates
          </Button>
          <Button variant="danger" onClick={() => onRecycle(others)}>
            <Trash2 className="size-4" /> Recycle {others.length} other{others.length === 1 ? "" : "s"}
          </Button>
        </div>
      </div>

      <ul className="mt-3 divide-y divide-zinc-800/70 overflow-hidden rounded-lg border border-zinc-800/70">
        {group.videos.map((v, i) => {
          const kept = v.id === keep;
          const src = thumbSrc(v);
          const res = resolutionLabel(v.width, v.height);
          const path = v.path ?? "";
          return (
            <li key={v.id} className={clsx("flex items-center gap-3 px-3 py-2 text-sm", kept && "bg-emerald-500/10")}>
              <label className="flex w-16 shrink-0 cursor-pointer items-center gap-1.5 text-xs">
                <input type="radio" checked={kept} onChange={() => onKeep(v.id)} className="accent-emerald-500" />
                <span className={kept ? "text-emerald-300" : "text-subtle"}>Keep</span>
              </label>
              <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded bg-zinc-800">
                {src ? (
                  <img src={src} className="size-full object-cover" draggable={false} loading="lazy" />
                ) : (
                  <Film className="m-auto mt-3 size-5 text-subtle" />
                )}
              </div>
              <div className="min-w-0 flex-1" title={path}>
                <div className="flex items-center gap-2">
                  <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-px text-xs font-medium text-zinc-300">{driveOf(v)}</span>
                  <span className="truncate text-zinc-200">{v.filename}</span>
                </div>
                <div className="mt-0.5 truncate text-xs text-subtle">{parentFolder(path)}</div>
                {v.tags.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {v.tags.slice(0, 4).map((t) => (
                      <TagChip key={t.id} tag={t} small />
                    ))}
                  </div>
                )}
              </div>
              <div className="w-28 shrink-0 text-right text-xs tabular-nums">
                <div className="text-zinc-300">
                  {i === 0 && (
                    <span className="mr-1.5 text-emerald-400" title="Highest resolution, then biggest file">
                      Best
                    </span>
                  )}
                  {res ?? "?"}
                </div>
                <div className="text-subtle">{formatSize(v.size)}</div>
              </div>
              <div className="flex shrink-0 gap-0.5">
                <button
                  onClick={() => playItem(fromLibrary(v))}
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  title="Play this version"
                >
                  <Play className="size-3.5" />
                </button>
                <button
                  onClick={() => api.revealInExplorer(path).catch(toastError)}
                  className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                  title="Show in Explorer"
                >
                  <FolderOpen className="size-3.5" />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function SimilarList({ crossOnly }: { crossOnly: boolean }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const { data: all = [], isLoading } = useQuery({ queryKey: ["similar"], queryFn: api.listSimilar });
  // Which version to keep per group; unset means the best one.
  const [keep, setKeep] = useState<Record<string, number>>({});
  const [recycling, setRecycling] = useState<{ keep: number; others: LibraryVideo[] } | null>(null);
  const groups = crossOnly ? all.filter((g) => g.crossDrive) : all;
  const keyOf = (g: SimilarGroup) => g.videos.map((v) => v.id).join("-");

  if (isLoading) {
    return (
      <div aria-busy="true" aria-label="Loading similar videos" className="space-y-4">
        {Array.from({ length: 3 }, (_, i) => (
          <div key={i} className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4">
            <div className="flex items-center justify-between gap-4">
              <div className="space-y-2">
                <Skeleton className="h-4 w-56" />
                <Skeleton className="h-3 w-40" />
              </div>
              <Skeleton className="h-8 w-36 rounded-md" />
            </div>
            <div className="mt-3 space-y-2">
              {[0, 1].map((j) => (
                <div key={j} className="flex items-center gap-3 rounded-lg border border-zinc-800 bg-zinc-950/40 p-2.5">
                  <Skeleton className="h-14 w-24 shrink-0 rounded-md" />
                  <div className="flex-1 space-y-2">
                    <Skeleton className="h-4 w-48" />
                    <Skeleton className="h-3 w-64" />
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    );
  }
  if (!groups.length)
    return (
      <EmptyState icon={<Sparkles className="size-10" />} title={crossOnly && all.length ? "No matches across drives" : "Nothing looks alike"}>
        Cinedex looks for videos with the same length and similar names: other resolutions, renamed or re-downloaded files. Only
        videos it has seen are compared, so scan your drives first.
      </EmptyState>
    );

  return (
    <>
      <div className="space-y-4">
        {groups.map((g) => {
          const k = keyOf(g);
          const kept = keep[k] ?? g.videos[0].id;
          return (
            <SimilarCard
              key={k}
              group={g}
              keep={kept}
              onKeep={(id) => setKeep((m) => ({ ...m, [k]: id }))}
              onRecycle={(others) => setRecycling({ keep: kept, others })}
              onDismiss={() =>
                api.dismissSimilar(g.videos.map((v) => v.id)).then(() => {
                  qc.invalidateQueries({ queryKey: ["similar"] });
                  toast("Marked as different videos");
                }, toastError)
              }
            />
          );
        })}
      </div>
      {recycling && (
        <RecycleDialog
          paths={recycling.others.flatMap((v) => (v.path ? [v.path] : []))}
          note="They go to the Recycle Bin. Their labels, watch history, watched mark and watchlist entry move to the version you keep."
          before={() => api.mergeVideos(recycling.keep, recycling.others.map((v) => v.id))}
          onDone={() => qc.invalidateQueries()}
          onClose={() => setRecycling(null)}
        />
      )}
    </>
  );
}

function Tab({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "rounded-md px-3 py-1.5 text-sm",
        active ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200",
      )}
    >
      {children}
    </button>
  );
}

export function DuplicatesPage() {
  const qc = useQueryClient();
  const { data: groups = [], isLoading, isFetching } = useQuery({ queryKey: ["duplicates"], queryFn: api.listDuplicates });
  const { data: similar } = useQuery({ queryKey: ["similar"], queryFn: api.listSimilar });
  const [tab, setTab] = useState<"exact" | "similar">("exact");
  const [crossOnly, setCrossOnly] = useState(false);
  // Which copy to keep per video; unset means the default.
  const [keep, setKeep] = useState<Record<number, string>>({});
  const [recycling, setRecycling] = useState<string[] | null>(null);

  const keepOf = (g: DuplicateGroup) => keep[g.video.id] ?? defaultKeep(g);
  const total = groups.reduce((sum, g) => sum + g.reclaimable, 0);
  const allExtras = groups.flatMap((g) => g.copies.filter((c) => c.exists && c.path !== keepOf(g)).map((c) => c.path));

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Duplicates"
        subtitle={
          tab === "similar"
            ? similar?.length
              ? `${similar.length} group${similar.length === 1 ? "" : "s"} of different files that look like the same video · ${formatSize(similar.reduce((n, g) => n + g.reclaimable, 0))} could be freed`
              : undefined
            : isLoading
              ? "Checking copies…"
              : groups.length
              ? `${groups.length} video${groups.length === 1 ? " has" : "s have"} extra copies · ${formatSize(total)} could be freed`
              : undefined
        }
        actions={
          <>
            {isFetching && !isLoading && <Loader2 className="size-4 animate-spin text-subtle" />}
            <ScanDriveButton />
            {tab === "exact" && groups.length > 1 && (
              <Button variant="danger" onClick={() => setRecycling(allExtras)}>
                <Trash2 className="size-4" /> Recycle all extras
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 flex items-center gap-1">
        <Tab active={tab === "exact"} onClick={() => setTab("exact")}>
          Exact copies{groups.length ? ` (${groups.length})` : ""}
        </Tab>
        <Tab active={tab === "similar"} onClick={() => setTab("similar")}>
          Likely the same video{similar?.length ? ` (${similar.length})` : ""}
        </Tab>
        {tab === "similar" && (
          <label className="ml-auto flex items-center gap-2 text-sm text-zinc-400">
            <input type="checkbox" checked={crossOnly} onChange={(e) => setCrossOnly(e.target.checked)} className="accent-violet-500" />
            Only across drives
          </label>
        )}
      </div>

      {tab === "similar" && <SimilarList crossOnly={crossOnly} />}

      {tab === "exact" && !isLoading && !groups.length && (
        <EmptyState icon={<Copy className="size-10" />} title="No duplicates found">
          Cinedex compares videos it has seen: in folders you've opened, favorites, and scanned drives. Scan a drive to check
          everything on it.
        </EmptyState>
      )}

      <div className={clsx("space-y-4", tab !== "exact" && "hidden")}>
        {isLoading &&
          !groups.length &&
          Array.from({ length: 3 }, (_, i) => (
            <div key={i} className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4">
              <div className="flex items-start gap-4">
                <Skeleton className="h-20 w-36 shrink-0 rounded-lg" />
                <div className="min-w-0 flex-1 space-y-2">
                  <Skeleton className="h-4 w-56" />
                  <Skeleton className="h-3.5 w-40" />
                </div>
                <Skeleton className="h-8 w-36 rounded-md" />
              </div>
              <div className="mt-3 space-y-1.5">
                {[0, 1].map((j) => (
                  <Skeleton key={j} className="h-9 w-full rounded-lg" />
                ))}
              </div>
            </div>
          ))}
        {groups.map((g) => (
          <GroupCard
            key={g.video.id}
            group={g}
            keep={keepOf(g)}
            onKeep={(path) => setKeep((k) => ({ ...k, [g.video.id]: path }))}
            onRecycle={setRecycling}
          />
        ))}
      </div>

      {recycling && (
        <RecycleDialog
          paths={recycling}
          onDone={() => qc.invalidateQueries()}
          onClose={() => setRecycling(null)}
        />
      )}
    </div>
  );
}
