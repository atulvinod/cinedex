import { useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import type { SmartLabel } from "../api/types";
import { toastError } from "../store";
import { Button, Modal } from "./ui";

export const SMART_COLORS = ["#a78bfa", "#38bdf8", "#34d399", "#fbbf24", "#f472b6", "#fb923c", "#f87171", "#a1a1aa"];

export const smartLabelUrl = (s: Pick<SmartLabel, "id" | "query">) => `/search?q=${encodeURIComponent(s.query)}&smart=${s.id}`;

/** Create a smart label from a search, or rename / recolour an existing one. */
export function SmartLabelDialog({ query, existing, onClose }: { query?: string; existing?: SmartLabel; onClose: () => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(existing?.name ?? "");
  const [color, setColor] = useState(existing?.color ?? SMART_COLORS[0]);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setBusy(true);
    try {
      if (existing) {
        await api.updateSmartLabel(existing.id, { name, color });
      } else {
        const created = await api.createSmartLabel(name, query ?? "", color);
        navigate(smartLabelUrl(created), { replace: true });
      }
      qc.invalidateQueries({ queryKey: ["smart-labels"] });
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={existing ? "Rename smart label" : "Save as smart label"} onClose={() => !busy && onClose()}>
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
          placeholder="Unwatched 4K"
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-violet-500"
        />
        {!existing && (
          <div className="mt-2 truncate font-mono text-xs text-zinc-500" title={query}>
            {query}
          </div>
        )}
        <div className="mt-3 flex gap-2">
          {SMART_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              className={clsx("size-6 rounded-full ring-offset-2 ring-offset-zinc-900", color === c && "ring-2 ring-zinc-200")}
              style={{ backgroundColor: c }}
              title={c}
            />
          ))}
        </div>
        <p className="mt-3 text-xs text-zinc-500">
          It appears in the sidebar and always shows what currently matches, so new videos join it automatically.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={busy || !name.trim()}>
            {existing ? "Save" : "Save smart label"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
