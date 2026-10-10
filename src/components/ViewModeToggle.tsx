import clsx from "clsx";
import { LayoutGrid, List } from "lucide-react";
import { useUi } from "../store";

/** Grid/list switch for video grids; the choice is shared by every page. */
export function ViewModeToggle() {
  const { viewMode, setViewMode } = useUi();
  return (
    <div className="ml-1 flex rounded-md bg-zinc-900 p-0.5">
      {(["grid", "list"] as const).map((m) => (
        <button
          key={m}
          onClick={() => setViewMode(m)}
          className={clsx("rounded p-1.5", viewMode === m ? "bg-zinc-700 text-zinc-100" : "text-zinc-500 hover:text-zinc-200")}
          title={m === "grid" ? "Grid view" : "List view"}
        >
          {m === "grid" ? <LayoutGrid className="size-4" /> : <List className="size-4" />}
        </button>
      ))}
    </div>
  );
}
