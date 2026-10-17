import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Copy, Film, FolderOpen, HardDrive, Loader2, Play, ScanSearch, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import type { DuplicateGroup } from "../api/types";
import { parentFolder } from "../components/Sidebar";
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
              <HardDrive className="size-4 text-zinc-500" />
              <span className="flex-1 truncate">{d.label}</span>
              <span className="text-xs text-zinc-500">{d.path.slice(0, 2)}</span>
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

function RecycleDialog({ paths, onDone, onClose }: { paths: string[]; onDone: () => void; onClose: () => void }) {
  const toast = useUi((s) => s.toast);
  const [withSubs, setWithSubs] = useState(true);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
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
      <p className="mt-3 text-sm text-zinc-400">
        They go to the Recycle Bin. The copy you're keeping stays, along with its labels, history and watchlist entry.
      </p>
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
            <div className="flex size-full items-center justify-center text-zinc-600">
              <Film className="size-7" strokeWidth={1.5} />
            </div>
          )}
          {v.durationS != null && (
            <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 py-px text-[10px] font-medium tabular-nums text-zinc-100">
              {formatDuration(v.durationS)}
            </span>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium text-zinc-100" title={v.filename}>
            {v.filename}
          </div>
          <div className="mt-0.5 text-xs text-zinc-500">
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
                <span className={kept ? "text-emerald-300" : "text-zinc-500"}>Keep</span>
              </label>
              <span className="shrink-0 rounded bg-zinc-800 px-1.5 py-px text-[10px] font-medium text-zinc-300">{c.path.slice(0, 2)}</span>
              <div className="min-w-0 flex-1" title={c.path}>
                <div className="truncate text-zinc-200">{c.path.slice(c.path.lastIndexOf("\\") + 1)}</div>
                <div className="truncate text-xs text-zinc-500">{parentFolder(c.path)}</div>
              </div>
              <span className="shrink-0 text-xs text-zinc-500">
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

export function DuplicatesPage() {
  const qc = useQueryClient();
  const { data: groups = [], isLoading, isFetching } = useQuery({ queryKey: ["duplicates"], queryFn: api.listDuplicates });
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
          isLoading
            ? "Checking copies…"
            : groups.length
              ? `${groups.length} video${groups.length === 1 ? " has" : "s have"} extra copies · ${formatSize(total)} could be freed`
              : undefined
        }
        actions={
          <>
            {isFetching && !isLoading && <Loader2 className="size-4 animate-spin text-zinc-500" />}
            <ScanDriveButton />
            {groups.length > 1 && (
              <Button variant="danger" onClick={() => setRecycling(allExtras)}>
                <Trash2 className="size-4" /> Recycle all extras
              </Button>
            )}
          </>
        }
      />

      {!isLoading && !groups.length && (
        <EmptyState icon={<Copy className="size-10" />} title="No duplicates found">
          Cinedex compares videos it has seen: in folders you've opened, favorites, and scanned drives. Scan a drive to check
          everything on it.
        </EmptyState>
      )}

      <div className="space-y-4">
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
