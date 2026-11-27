import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { AlertTriangle, CheckCircle2, FileX2, Loader2, RefreshCw, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import type { MissingFile, MissingReport } from "../api/types";
import { formatSize } from "../lib/format";
import { toastError, useUi } from "../store";
import { Button, ConfirmDialog } from "./ui";

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
/** Rows drawn at once; the rest are still selected and cleaned. */
const SHOWN = 200;

const folderOf = (path: string) => path.slice(0, path.lastIndexOf("\\")) || path;

/** What goes with a file's record when it's removed: labels and history, unless a copy remains. */
const losesData = (f: MissingFile) => !f.otherCopy && (f.labelled || f.watched);

function Tag({ children, tone = "zinc" }: { children: React.ReactNode; tone?: "zinc" | "amber" | "emerald" }) {
  return (
    <span
      className={clsx(
        "shrink-0 rounded px-1.5 py-px text-xs font-medium",
        tone === "amber" && "bg-amber-500/15 text-amber-300",
        tone === "emerald" && "bg-emerald-500/15 text-emerald-300",
        tone === "zinc" && "bg-zinc-800 text-zinc-300",
      )}
    >
      {children}
    </span>
  );
}

/**
 * Videos deleted outside Cinedex still have records, and show up as if their drive weren't
 * connected. This finds them (only on drives that are connected) and removes the records.
 */
export function MissingFiles() {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [report, setReport] = useState<MissingReport | null>(null);
  const [include, setInclude] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [unselected, setUnselected] = useState<Set<string>>(new Set());
  const [confirm, setConfirm] = useState(false);

  const check = (drives = include) => {
    setChecking(true);
    api
      .findMissing(drives)
      .then((r) => {
        setReport(r);
        setUnselected(new Set());
      }, toastError)
      .finally(() => setChecking(false));
  };

  const files = report?.files ?? [];
  const picked = files.filter((f) => !unselected.has(f.path));
  const losing = picked.filter(losesData).length;

  const clean = () => {
    setCleaning(true);
    api
      .cleanMissing(picked.map((f) => f.path))
      .then(async (c) => {
        toast(
          c.videos === c.files
            ? `Removed ${plural(c.videos, "missing video")} from the library`
            : `Removed ${plural(c.files, "missing file")} (${plural(c.videos, "video")} gone entirely)`,
        );
        await qc.invalidateQueries();
        check();
      }, toastError)
      .finally(() => setCleaning(false));
  };

  const toggle = (path: string) =>
    setUnselected((s) => {
      const next = new Set(s);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  return (
    <section className="surface-card mb-6 rounded-2xl border border-zinc-800/85 bg-zinc-900/50 p-5">
      <div className="flex items-start gap-3">
        <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-zinc-800/90 text-zinc-200 ring-1 ring-inset ring-white/10">
          <FileX2 className="size-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold text-zinc-100">Missing files</h2>
          <p className="mt-0.5 text-[13px] text-zinc-400">
            {report == null
              ? "Videos deleted or moved outside Cinedex keep their records and show as “not connected”. Check your connected drives for them and clear them out."
              : files.length
                ? `${plural(files.length, "file")} on connected drives ${files.length === 1 ? "is" : "are"} gone.`
                : report.heldBack.length
                  ? "Nothing else is missing."
                  : "Nothing is missing: every video on your connected drives is where Cinedex expects it."}
          </p>
        </div>
        <Button variant={report ? "ghost" : "primary"} onClick={() => check()} disabled={checking || cleaning}>
          {checking ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          {checking ? "Checking…" : report ? "Check again" : "Check now"}
        </Button>
      </div>

      {report?.heldBack.map((d) => (
        <div key={d.letter} className="mt-3 flex items-start gap-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2.5 text-[13px]">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" />
          <div className="min-w-0 flex-1 text-zinc-300">
            Most of {d.letter} looks gone ({d.missing.toLocaleString()} of {plural(d.total, "file")}), so it's left out. If a different disk now
            uses {d.letter}, plug the right one in, or move its records from that drive's card below.
          </div>
          <Button
            variant="ghost"
            onClick={() => {
              const next = [...include, d.letter];
              setInclude(next);
              check(next);
            }}
          >
            Include {d.letter} anyway
          </Button>
        </div>
      ))}

      {files.length > 0 && (
        <>
          <div className="mt-4 flex items-center gap-3 border-b border-zinc-800 pb-2 text-xs text-subtle">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                className="size-4 accent-violet-500"
                checked={unselected.size === 0}
                ref={(el) => {
                  if (el) el.indeterminate = unselected.size > 0 && unselected.size < files.length;
                }}
                onChange={() => setUnselected(unselected.size === 0 ? new Set(files.map((f) => f.path)) : new Set())}
              />
              {picked.length.toLocaleString()} of {plural(files.length, "file")} selected
            </label>
          </div>
          <ul className="max-h-80 overflow-y-auto">
            {files.slice(0, SHOWN).map((f) => (
              <li key={f.path}>
                <label className="flex cursor-pointer items-center gap-3 rounded-md px-1 py-1.5 hover:bg-zinc-800/50">
                  <input type="checkbox" className="size-4 shrink-0 accent-violet-500" checked={!unselected.has(f.path)} onChange={() => toggle(f.path)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm text-zinc-200" title={f.filename}>
                      {f.filename}
                    </span>
                    <span className="block truncate text-xs text-subtle" title={f.path}>
                      {folderOf(f.path)}
                      {f.size > 0 && ` · ${formatSize(f.size)}`}
                    </span>
                  </span>
                  {f.otherCopy ? (
                    <Tag tone="emerald">Copy elsewhere</Tag>
                  ) : (
                    <>
                      {f.labelled && <Tag tone="amber">Labelled</Tag>}
                      {f.watched && <Tag tone="amber">Watch history</Tag>}
                    </>
                  )}
                </label>
              </li>
            ))}
            {files.length > SHOWN && (
              <li className="px-1 py-2 text-xs text-subtle">…and {plural(files.length - SHOWN, "more file")} (selected along with the rest)</li>
            )}
          </ul>
          <div className="mt-3 flex items-center gap-3 border-t border-zinc-800 pt-3">
            <p className="min-w-0 flex-1 text-xs text-subtle">
              {losing > 0
                ? `${plural(losing, "video")} will lose ${losing === 1 ? "its" : "their"} labels and watch history. Files with a copy elsewhere keep theirs.`
                : "Only the records go; nothing on disk is touched."}
            </p>
            <Button variant="danger" disabled={!picked.length || cleaning || checking} onClick={() => (losing ? setConfirm(true) : clean())}>
              {cleaning ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
              Remove {plural(picked.length, "record")}
            </Button>
          </div>
        </>
      )}
      {report && !files.length && !report.heldBack.length && (
        <div className="mt-3 flex items-center gap-2 text-[13px] text-emerald-300">
          <CheckCircle2 className="size-4" /> All clear
        </div>
      )}

      {confirm && (
        <ConfirmDialog
          title={`Remove ${plural(picked.length, "missing file")}?`}
          message={
            <>
              {plural(losing, "video")} with no other copy will lose {losing === 1 ? "its" : "their"} labels and watch history. Nothing on
              disk is touched; if a file comes back, Cinedex adds it again as new.
            </>
          }
          confirmLabel="Remove records"
          danger
          onConfirm={clean}
          onClose={() => setConfirm(false)}
        />
      )}
    </section>
  );
}
