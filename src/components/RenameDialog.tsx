import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import { toastError, useUi } from "../store";
import { Button, Modal } from "./ui";

/**
 * Rename a video or subtitle file. For a video, its paired subtitles can be renamed along
 * with it (keeping their language suffix), so they stay matched.
 */
export function RenameDialog({
  path,
  isVideo,
  subtitleCount,
  onClose,
}: {
  path: string;
  /** Videos get the option to rename their matching subtitles too. */
  isVideo: boolean;
  /** Matching subtitles, when known (folder view); the backend finds them either way. */
  subtitleCount?: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const oldName = path.slice(path.lastIndexOf("\\") + 1);
  const [name, setName] = useState(oldName);
  const [withSubs, setWithSubs] = useState(true);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      const r = await api.renameFile(path, name, isVideo && withSubs);
      useUi.getState().clearSelection();
      qc.invalidateQueries();
      if (r.failed.length) {
        toast(`Renamed, but couldn't rename ${r.failed.join(", ")}`, "error");
      } else if (r.renamedSubtitles) {
        toast(`Renamed with ${r.renamedSubtitles} subtitle${r.renamedSubtitles === 1 ? "" : "s"}`);
      }
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Rename" onClose={onClose}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          // Like Explorer: preselect the name without the extension.
          onFocus={(e) => {
            const dot = e.currentTarget.value.lastIndexOf(".");
            e.currentTarget.setSelectionRange(0, dot > 0 ? dot : e.currentTarget.value.length);
          }}
          spellCheck={false}
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-violet-500"
        />
        {isVideo && subtitleCount !== 0 && (
          <label className="mt-3 flex items-center gap-2 text-sm text-zinc-300">
            <input type="checkbox" checked={withSubs} onChange={(e) => setWithSubs(e.target.checked)} className="accent-violet-500" />
            {subtitleCount == null
              ? "Also rename matching subtitles"
              : `Also rename ${subtitleCount} matching subtitle${subtitleCount === 1 ? "" : "s"}`}
          </label>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim() || name.trim() === oldName}>
            {busy && <Loader2 className="size-4 animate-spin" />} Rename
          </Button>
        </div>
      </form>
    </Modal>
  );
}
