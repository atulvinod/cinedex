import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Minus, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { api, resolveVideoIds } from "../api";
import type { CardItem, Tag } from "../api/types";
import { toastError } from "../store";
import { Popover } from "./ui";

export function TagChip({ tag, onClick, small }: { tag: Tag; onClick?: () => void; small?: boolean }) {
  return (
    <span
      onClick={onClick}
      className={clsx(
        "inline-flex max-w-full items-center gap-1 truncate rounded-full border font-medium",
        small ? "px-1.5 py-px text-[10px]" : "px-2 py-0.5 text-xs",
        onClick && "cursor-pointer hover:brightness-125",
      )}
      style={{ borderColor: `${tag.color}66`, backgroundColor: `${tag.color}22`, color: tag.color }}
    >
      <span className="truncate">{tag.name}</span>
    </span>
  );
}

type Mark = "all" | "some" | "none";

/** Add/remove tags on a set of cards. Unindexed files get fingerprinted on first change. */
export function TagPicker({ items, x, y, onClose }: { items: CardItem[]; x: number; y: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const [filter, setFilter] = useState("");
  const [overrides, setOverrides] = useState<Record<number, Mark>>({});
  const [busy, setBusy] = useState(false);

  const initial = useMemo(() => {
    const counts = new Map<number, number>();
    for (const item of items) for (const t of item.video?.tags ?? []) counts.set(t.id, (counts.get(t.id) ?? 0) + 1);
    return counts;
  }, [items]);

  const markOf = (id: number): Mark => {
    if (overrides[id]) return overrides[id];
    const n = initial.get(id) ?? 0;
    return n === 0 ? "none" : n === items.length ? "all" : "some";
  };

  const apply = async (tagId: number, next: Mark) => {
    setBusy(true);
    try {
      const ids = await resolveVideoIds(items);
      if (next === "all") await api.addTags(ids, [tagId]);
      else await api.removeTags(ids, [tagId]);
      setOverrides((o) => ({ ...o, [tagId]: next }));
      qc.invalidateQueries();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const name = filter.trim();
    if (!name) return;
    try {
      const tag = await api.createTag(name);
      setFilter("");
      await apply(tag.id, "all");
    } catch (e) {
      toastError(e);
    }
  };

  const q = filter.trim().toLowerCase();
  const visible = tags.filter((t) => t.name.toLowerCase().includes(q));
  const exact = tags.some((t) => t.name.toLowerCase() === q);

  return (
    <Popover x={x} y={y} onClose={onClose} className="w-64 p-2">
      <div className="mb-1 px-1 text-xs text-zinc-500">
        Tags for {items.length === 1 ? `"${items[0].name}"` : `${items.length} videos`}
      </div>
      <div className="relative mb-2">
        <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-zinc-500" />
        <input
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !q) return;
            const match = tags.find((t) => t.name.toLowerCase() === q);
            if (match) apply(match.id, markOf(match.id) === "all" ? "none" : "all");
            else create();
          }}
          placeholder="Find or create a tag…"
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 py-1.5 pl-7 pr-2 text-sm outline-none focus:border-violet-500"
        />
      </div>
      <div className={clsx("max-h-64 overflow-y-auto", busy && "pointer-events-none opacity-60")}>
        {visible.map((t) => {
          const mark = markOf(t.id);
          return (
            <button
              key={t.id}
              onClick={() => apply(t.id, mark === "all" ? "none" : "all")}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-800"
            >
              <span
                className={clsx(
                  "flex size-4 items-center justify-center rounded border",
                  mark === "none" ? "border-zinc-600" : "border-violet-500 bg-violet-600 text-white",
                )}
              >
                {mark === "all" && <Check className="size-3" />}
                {mark === "some" && <Minus className="size-3" />}
              </span>
              <span className="size-2.5 rounded-full" style={{ backgroundColor: t.color }} />
              <span className="flex-1 truncate">{t.name}</span>
              <span className="text-xs text-zinc-600">{t.count}</span>
            </button>
          );
        })}
        {q && !exact && (
          <button
            onClick={create}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-violet-300 hover:bg-zinc-800"
          >
            <Plus className="size-4" /> Create "{filter.trim()}"
          </button>
        )}
        {!q && tags.length === 0 && <div className="px-2 py-3 text-center text-xs text-zinc-500">Type to create your first tag</div>}
      </div>
    </Popover>
  );
}
