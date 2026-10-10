import { useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import { toastError, useUi } from "../store";
import { Button, Modal } from "./ui";

const MAX_LISTED = 5;

/** Confirm moving files to the Recycle Bin; videos can take their matching subtitles along. */
export function DeleteDialog({
  paths,
  hasVideos,
  onClose,
}: {
  paths: string[];
  /** Offer to delete the videos' matching subtitles too. */
  hasVideos: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [withSubs, setWithSubs] = useState(true);
  const [busy, setBusy] = useState(false);
  const names = paths.map((p) => p.slice(p.lastIndexOf("\\") + 1));
  const what = paths.length === 1 ? `"${names[0]}"` : `${paths.length} files`;

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.deleteFiles(paths, hasVideos && withSubs);
      useUi.getState().clearSelection();
      qc.invalidateQueries();
      const subs = r.subtitlesDeleted ? ` and ${r.subtitlesDeleted} subtitle${r.subtitlesDeleted === 1 ? "" : "s"}` : "";
      if (r.failed.length) {
        toast(
          `Moved ${r.deleted} file${r.deleted === 1 ? "" : "s"}${subs} to the Recycle Bin. Couldn't delete ${r.failed.join(", ")} (open in another program?)`,
          "error",
        );
      } else {
        toast(`Moved ${r.deleted} file${r.deleted === 1 ? "" : "s"}${subs} to the Recycle Bin`);
      }
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Delete ${what}?`} onClose={onClose}>
      {paths.length > 1 && (
        <ul className="mb-3 space-y-0.5 text-sm text-zinc-300">
          {names.slice(0, MAX_LISTED).map((n, i) => (
            <li key={i} className="truncate">
              {n}
            </li>
          ))}
          {names.length > MAX_LISTED && <li className="text-zinc-500">…and {names.length - MAX_LISTED} more</li>}
        </ul>
      )}
      <p className="text-sm text-zinc-400">
        {paths.length === 1 ? "It" : "They"}'ll be moved to the Recycle Bin, so you can restore {paths.length === 1 ? "it" : "them"}{" "}
        from there. Deleted videos are removed from the library along with their tags and watch history.
      </p>
      {hasVideos && (
        <label className="mt-3 flex items-center gap-2 text-sm text-zinc-300">
          <input type="checkbox" checked={withSubs} onChange={(e) => setWithSubs(e.target.checked)} className="accent-violet-500" />
          Also delete matching subtitles
        </label>
      )}
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" disabled={busy} onClick={submit}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />} Move to Recycle Bin
        </Button>
      </div>
    </Modal>
  );
}
