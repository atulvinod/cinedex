import clsx from "clsx";
import { LayoutGrid, List } from "lucide-react";
import { useUi } from "../store";

type ViewMode = "grid" | "list";

/**
 * Grid/list switch. By default it drives the video grids' shared view mode; pass `value` and
 * `onChange` for a page that keeps its own (e.g. the watchlist).
 */
export function ViewModeToggle({ value, onChange }: { value?: ViewMode; onChange?: (m: ViewMode) => void } = {}) {
  const { viewMode, setViewMode } = useUi();
  const current = value ?? viewMode;
  const set = onChange ?? setViewMode;
  return (
    <div className="ml-1 flex gap-0.5 rounded-lg border border-zinc-800 bg-zinc-900/70 p-0.5">
      {(["grid", "list"] as const).map((m) => (
        <button
          key={m}
          onClick={() => set(m)}
          className={clsx(
            "rounded-md p-1.5 transition-colors",
            current === m ? "bg-zinc-800 text-zinc-50 shadow-xs" : "text-subtle hover:text-zinc-200",
          )}
          title={m === "grid" ? "Grid view" : "List view"}
        >
          {m === "grid" ? <LayoutGrid className="size-4" /> : <List className="size-4" />}
        </button>
      ))}
    </div>
  );
}
