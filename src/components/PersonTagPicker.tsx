import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Plus, Search } from "lucide-react";
import { useMemo, useState } from "react";
import { api } from "../api";
import type { Person } from "../api/types";
import { personName } from "../lib/faces";
import { toastError } from "../store";
import { Popover } from "./ui";

/** Add/remove labels directly on a person's profile, or create a new label on the fly. */
export function PersonTagPicker({
  person,
  x,
  y,
  onClose,
}: {
  person: Person;
  x: number;
  y: number;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const [filter, setFilter] = useState("");
  const [overrides, setOverrides] = useState<Record<number, boolean>>({});
  const [busy, setBusy] = useState(false);

  const initial = useMemo(() => new Set(person.tags.map((t) => t.id)), [person.tags]);

  const hasTag = (id: number) => (id in overrides ? overrides[id] : initial.has(id));

  const toggle = async (tagId: number, next: boolean) => {
    setBusy(true);
    try {
      if (next) await api.addPersonTags([person.id], [tagId]);
      else await api.removePersonTags([person.id], [tagId]);
      setOverrides((o) => ({ ...o, [tagId]: next }));
      qc.invalidateQueries({ queryKey: ["people"] });
      qc.invalidateQueries({ queryKey: ["tags"] });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const name = filter.trim();
    if (!name || busy) return;
    setBusy(true);
    try {
      const tag = await api.createTag(name);
      setFilter("");
      await api.addPersonTags([person.id], [tag.id]);
      setOverrides((o) => ({ ...o, [tag.id]: true }));
      qc.invalidateQueries({ queryKey: ["people"] });
      qc.invalidateQueries({ queryKey: ["tags"] });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const q = filter.trim().toLowerCase();
  // Assigned labels first, then labels already used on people, then alphabetical.
  const visible = useMemo(
    () =>
      tags
        .filter((t) => t.name.toLowerCase().includes(q))
        .sort((a, b) => {
          const ha = initial.has(a.id) ? 0 : 1;
          const hb = initial.has(b.id) ? 0 : 1;
          if (ha !== hb) return ha - hb;
          const pa = a.peopleCount > 0 ? 0 : 1;
          const pb = b.peopleCount > 0 ? 0 : 1;
          if (pa !== pb) return pa - pb;
          return a.name.localeCompare(b.name);
        }),
    [tags, q, initial],
  );
  const exact = tags.some((t) => t.name.toLowerCase() === q);

  return (
    <Popover x={x} y={y} onClose={onClose} className="w-64 p-2">
      <div className="mb-1 truncate px-1 text-xs text-subtle">Labels for {personName(person)}</div>
      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
        <input
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !q) return;
            e.preventDefault();
            const match = tags.find((t) => t.name.toLowerCase() === q);
            if (match) toggle(match.id, !hasTag(match.id));
            else create();
          }}
          placeholder="Find or create a label…"
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 py-1.5 pl-7 pr-2 text-sm outline-none focus:border-violet-500"
        />
      </div>
      <div className={clsx("max-h-64 overflow-y-auto", busy && "pointer-events-none opacity-60")}>
        {visible.map((t) => {
          const on = hasTag(t.id);
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => toggle(t.id, !on)}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-800"
            >
              <span
                className={clsx(
                  "flex size-4 shrink-0 items-center justify-center rounded border",
                  on ? "border-violet-500 bg-violet-600 text-white" : "border-zinc-600",
                )}
              >
                {on && <Check className="size-3" />}
              </span>
              <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: t.color }} />
              <span className="flex-1 truncate">{t.name}</span>
              {t.peopleCount > 0 && <span className="text-xs text-subtle">{t.peopleCount}</span>}
            </button>
          );
        })}
        {q && !exact && (
          <button
            type="button"
            onClick={create}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-violet-300 hover:bg-zinc-800"
          >
            <Plus className="size-4" /> Create "{filter.trim()}"
          </button>
        )}
        {!q && tags.length === 0 && (
          <div className="px-2 py-3 text-center text-xs text-subtle">Type a name to create your first label</div>
        )}
      </div>
    </Popover>
  );
}
