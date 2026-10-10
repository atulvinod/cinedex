import clsx from "clsx";
import { ArrowDown, ArrowUp, ArrowUpDown, Check } from "lucide-react";
import { useState } from "react";
import { SORT_OPTIONS } from "../lib/sort";
import { type SortScope, useUi } from "../store";
import { Button, Popover } from "./ui";

/** Sort picker plus a direction toggle; each page (scope) remembers its own choice. */
export function SortMenu({ scope }: { scope: SortScope }) {
  const { key: sortKey, dir: sortDir } = useUi((s) => s.sorts[scope]);
  const setSort = useUi((s) => s.setSort);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const current = SORT_OPTIONS.find((o) => o.key === sortKey)!;
  return (
    <>
      <div className="flex items-center">
        <Button
          variant="ghost"
          className="rounded-r-none"
          title="Sort by"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setAnchor({ x: r.left, y: r.bottom + 4 });
          }}
        >
          <ArrowUpDown className="size-4" /> {current.label}
        </Button>
        <button
          onClick={() => setSort(scope, { key: sortKey, dir: sortDir === "asc" ? "desc" : "asc" })}
          className="rounded-r-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          title={`${sortDir === "asc" ? current.asc : current.desc} (click to reverse)`}
        >
          {sortDir === "asc" ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
        </button>
      </div>
      {anchor && (
        <Popover x={anchor.x} y={anchor.y} onClose={() => setAnchor(null)} className="w-52 py-1 text-sm">
          {SORT_OPTIONS.map((o) => (
            <button
              key={o.key}
              onClick={() => {
                setSort(scope, { key: o.key, dir: o.key === sortKey ? sortDir : o.defaultDir });
                setAnchor(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800"
            >
              <Check className={clsx("size-3.5 text-violet-400", o.key !== sortKey && "invisible")} />
              <span className="flex-1 text-zinc-200">{o.label}</span>
              <span className="text-xs text-zinc-500">{o.key === sortKey ? (sortDir === "asc" ? o.asc : o.desc) : ""}</span>
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}
