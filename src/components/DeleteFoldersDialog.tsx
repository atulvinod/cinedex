import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import { folderName, formatSize } from "../lib/format";
import { toastError, useUi } from "../store";
import { Button, Modal } from "./ui";

const MAX_LISTED = 5;

/** Confirm moving whole folders (and everything inside) to the Recycle Bin. */
export function DeleteFoldersDialog({ paths, onDone, onClose }: { paths: string[]; onDone?: () => void; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [busy, setBusy] = useState(false);
  const { data: contents, isLoading } = useQuery({
    queryKey: ["folder-contents", paths],
    queryFn: () => api.folderContents(paths),
    staleTime: 0,
  });
  const names = paths.map(folderName);
  const what = paths.length === 1 ? `"${names[0]}"` : `${paths.length} folders`;

  const summary = () => {
    if (isLoading) return "Counting what's inside…";
    if (!contents || contents.files + contents.folders === 0) return paths.length === 1 ? "It's empty." : "They're empty.";
    const parts = [`${contents.videos} video${contents.videos === 1 ? "" : "s"}`];
    const others = contents.files - contents.videos;
    if (others > 0) parts.push(`${others} other file${others === 1 ? "" : "s"}`);
    if (contents.folders > 0) parts.push(`${contents.folders} subfolder${contents.folders === 1 ? "" : "s"}`);
    return `Contains ${parts.join(", ")} — ${formatSize(contents.totalSize)} in total.`;
  };

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.deleteFolders(paths);
      qc.invalidateQueries();
      const moved = `Moved ${r.deleted} folder${r.deleted === 1 ? "" : "s"} to the Recycle Bin`;
      if (r.failed.length) toast(`${moved}. Couldn't delete ${r.failed.join(", ")} (in use, or a whole drive?)`, "error");
      else toast(moved);
      onDone?.();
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
      <p className="text-sm text-zinc-200">{summary()}</p>
      <p className="mt-2 text-sm text-zinc-400">
        Everything inside, including subfolders, goes to the Recycle Bin, so you can restore it from there. Its videos are removed
        from the library along with their tags and watch history.
      </p>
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
