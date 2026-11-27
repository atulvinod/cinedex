import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowRightLeft, FolderOpen, HardDrive, Loader2, ScanSearch, Trash2, Unplug } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import type { Drive, DriveUsage, RepointCheck } from "../api/types";
import { DriveSpaceBar } from "../components/DriveSpace";
import { MissingFiles } from "../components/MissingFiles";
import { Skeleton } from "../components/Skeleton";
import { browseUrl } from "../components/Sidebar";
import { Button, EmptyState, Modal, PageHeader, Popover } from "../components/ui";
import { formatSize } from "../lib/format";
import { toastError, useUi } from "../store";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function Stat({ value, label, warn }: { value: string; label: string; warn?: boolean }) {
  return (
    <div>
      <div className={clsx("text-lg font-semibold tabular-nums", warn ? "text-amber-300" : "text-zinc-100")}>{value}</div>
      <div className="text-xs text-subtle">{label}</div>
    </div>
  );
}

function RepointDialog({ usage, target, onClose }: { usage: DriveUsage; target: Drive; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const to = target.path.slice(0, 2);
  const [busy, setBusy] = useState(false);
  const { data: check, error } = useQuery<RepointCheck>({
    queryKey: ["repoint-check", usage.letter, to],
    queryFn: () => api.checkRepoint(usage.letter, to),
    staleTime: 0,
  });
  const ratio = check && check.sampled ? check.found / check.sampled : 0;

  const run = async () => {
    setBusy(true);
    try {
      const moved = await api.repointDrive(usage.letter, to);
      qc.invalidateQueries();
      toast(`Moved ${plural(moved, "library entry", "library entries")} from ${usage.letter} to ${to}`);
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Move ${usage.letter} to ${target.label} (${to})?`} onClose={() => !busy && onClose()}>
      <p className="text-sm text-zinc-300">
        Use this when the drive that used to be {usage.letter} now shows up as {to}. Every library entry on {usage.letter}{" "}
        (videos, favorites and watchlist folders) moves to the same folders on {to}, keeping labels and history.
      </p>
      <div
        className={clsx(
          "mt-4 rounded-lg px-3 py-2.5 text-sm",
          !check ? "bg-zinc-800/60 text-zinc-400" : ratio >= 0.8 ? "bg-emerald-500/10 text-emerald-200" : "bg-amber-500/10 text-amber-200",
        )}
      >
        {error
          ? String(error)
          : !check
            ? "Checking whether the files are on " + to + "…"
            : check.sampled === 0
              ? `${usage.letter} has no video files in the library; only favorites and watchlist folders will move.`
              : `Found ${check.found} of ${check.sampled} sampled files on ${to}.` +
                (ratio >= 0.8 ? " This looks like the same drive." : " That's low; this may not be the same drive.")}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" onClick={run} disabled={busy || !check}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <ArrowRightLeft className="size-4" />} Move to {to}
        </Button>
      </div>
    </Modal>
  );
}

function ForgetDialog({ usage, onClose }: { usage: DriveUsage; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const removed = await api.forgetDrive(usage.letter);
      qc.invalidateQueries();
      toast(`Forgot ${usage.letter}: removed ${plural(removed, "video")} from the library`);
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };
  const shared = usage.videos - usage.onlyHere;
  return (
    <Modal title={`Forget ${usage.letter}?`} onClose={() => !busy && onClose()}>
      <p className="text-sm text-zinc-300">For a drive you've retired. No files are touched; this only cleans up the library.</p>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-sm text-zinc-400">
        <li>
          <span className="text-zinc-200">{plural(usage.onlyHere, "video")}</span> that only exist on {usage.letter} are removed, with
          their history and watchlist entries
          {usage.labelledOnlyHere > 0 && (
            <>
              {" "}
              (<span className="text-amber-300">{usage.labelledOnlyHere} of them have labels</span>)
            </>
          )}
          .
        </li>
        {shared > 0 && <li>{plural(shared, "video")} with copies on other drives stay, with everything attached.</li>}
        {usage.favorites + usage.watchlist > 0 && (
          <li>
            {plural(usage.favorites, "favorite")} and {plural(usage.watchlist, "watchlist item")} on {usage.letter} are removed.
          </li>
        )}
      </ul>
      <p className="mt-3 text-xs text-subtle">Tip: back up your library in Settings first if you might plug this drive back in.</p>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button variant="danger" onClick={run} disabled={busy}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Forget {usage.letter}
        </Button>
      </div>
    </Modal>
  );
}

function DriveCard({ usage, drive, connected }: { usage: DriveUsage; drive?: Drive; connected: Drive[] }) {
  const navigate = useNavigate();
  const toast = useUi((s) => s.toast);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [repointTo, setRepointTo] = useState<Drive | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const targets = connected.filter((d) => d.path.slice(0, 2).toUpperCase() !== usage.letter);

  return (
    <section
      className={clsx(
        "surface-card rounded-2xl border p-5",
        usage.connected ? "border-zinc-800/85 bg-zinc-900/50" : "border-amber-500/35 bg-amber-500/[0.06]",
      )}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-3">
          <div
            className={clsx(
              "flex size-10 items-center justify-center rounded-xl ring-1 ring-inset",
              usage.connected
                ? "bg-zinc-800/90 text-zinc-200 ring-white/10"
                : "bg-amber-500/15 text-amber-300 ring-amber-400/25",
            )}
          >
            {usage.connected ? <HardDrive className="size-5" /> : <Unplug className="size-5" />}
          </div>
          <div>
            <div className="font-semibold text-zinc-100">{drive ? `${drive.label} (${usage.letter})` : usage.letter}</div>
            <div className={clsx("mt-0.5 flex items-center gap-1.5 text-xs font-medium", usage.connected ? "text-emerald-400" : "text-amber-300")}>
              <span
                className={clsx(
                  "size-2 rounded-full",
                  usage.connected ? "bg-emerald-400 shadow-[0_0_8px_#34d399]" : "bg-amber-400",
                )}
              />
              {usage.connected ? "Connected" : "Not connected"}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {usage.connected ? (
            <>
              <Button variant="ghost" onClick={() => navigate(browseUrl(`${usage.letter}\\`))}>
                <FolderOpen className="size-4" /> Open
              </Button>
              <Button
                variant="ghost"
                title="Index every video on this drive in the background"
                onClick={() => api.scanFolder(`${usage.letter}\\`).then(() => toast(`Scanning ${usage.letter} in the background…`), toastError)}
              >
                <ScanSearch className="size-4" /> Scan
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="ghost"
                disabled={!targets.length}
                title={targets.length ? "The drive is plugged in under a different letter" : "Connect the drive first"}
                onClick={(e) => {
                  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                  setMenu({ x: r.left, y: r.bottom + 4 });
                }}
              >
                <ArrowRightLeft className="size-4" /> This drive is now…
              </Button>
              <Button variant="ghost" onClick={() => setForgetting(true)}>
                <Trash2 className="size-4" /> Forget…
              </Button>
            </>
          )}
        </div>
      </div>

      {usage.connected && drive && <DriveSpaceBar drive={drive} className="mt-4" />}

      <div className="mt-4 grid grid-cols-3 gap-4 sm:grid-cols-6">
        <Stat value={String(usage.videos)} label="videos" />
        <Stat value={formatSize(usage.totalSize)} label="in the library" />
        <Stat value={String(usage.onlyHere)} label="only on this drive" warn={!usage.connected && usage.onlyHere > 0} />
        <Stat value={String(usage.labelledOnlyHere)} label="of those labelled" />
        <Stat value={String(usage.favorites)} label="favorites" />
        <Stat value={String(usage.watchlist)} label="on the watchlist" />
      </div>

      {menu && (
        <Popover x={menu.x} y={menu.y} onClose={() => setMenu(null)} className="w-56 py-1 text-sm">
          {targets.map((d) => (
            <button
              key={d.path}
              onClick={() => {
                setMenu(null);
                setRepointTo(d);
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
      {repointTo && <RepointDialog usage={usage} target={repointTo} onClose={() => setRepointTo(null)} />}
      {forgetting && <ForgetDialog usage={usage} onClose={() => setForgetting(false)} />}
    </section>
  );
}

export function DrivesPage() {
  const { data: usage = [], isLoading } = useQuery({ queryKey: ["drive-overview"], queryFn: api.driveOverview });
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives });
  const offline = usage.filter((u) => !u.connected).length;
  const byLetter = new Map(drives.map((d) => [d.path.slice(0, 2).toUpperCase(), d]));

  return (
    <div className="max-w-5xl">
      <PageHeader
        title="Drives"
        subtitle={
          usage.length
            ? `Your library spans ${plural(usage.length, "drive")}${offline ? ` · ${offline} not connected` : " · all connected"}`
            : undefined
        }
      />
      {usage.some((u) => u.connected) && <MissingFiles />}
      {!isLoading && !usage.length && (
        <EmptyState icon={<HardDrive className="size-10" />} title="No drives in the library yet">
          Open a folder or scan a drive and its videos will show up here.
        </EmptyState>
      )}
      <div className="space-y-4">
        {isLoading &&
          !usage.length &&
          Array.from({ length: 2 }, (_, i) => (
            <div key={i} className="rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-4">
              <div className="flex items-start gap-3">
                <Skeleton className="size-10 shrink-0 rounded-lg" />
                <div className="min-w-0 flex-1">
                  <Skeleton className="h-5 w-44" />
                  <Skeleton className="mt-1.5 h-3.5 w-64" />
                </div>
                <Skeleton className="h-8 w-20 rounded-md" />
              </div>
              <Skeleton className="mt-3 h-2 w-full rounded-full" />
              <div className="mt-4 grid grid-cols-3 gap-4 border-t border-zinc-800/70 pt-3 sm:grid-cols-6">
                {Array.from({ length: 6 }, (_, j) => (
                  <div key={j}>
                    <Skeleton className="h-5 w-12" />
                    <Skeleton className="mt-1.5 h-3 w-16" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        {/* Disconnected drives first: they're the ones that may need attention. */}
        {[...usage]
          .sort((a, b) => Number(a.connected) - Number(b.connected) || a.letter.localeCompare(b.letter))
          .map((u) => (
            <DriveCard key={u.letter} usage={u} drive={byLetter.get(u.letter)} connected={drives} />
          ))}
      </div>
    </div>
  );
}
