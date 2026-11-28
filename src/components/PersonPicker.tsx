import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Minus, Plus, Search, User } from "lucide-react";
import { useMemo, useState, type CSSProperties } from "react";
import { api, resolveVideoIds } from "../api";
import type { CardItem, Person } from "../api/types";
import { faceUrl, personInitials, personName } from "../lib/faces";
import { toastError } from "../store";
import { Popover } from "./ui";

/** Round face picture, or initials when a person was added without a detected face. */
export function PersonAvatar({
  face,
  name,
  className,
  style,
}: {
  face?: string | null;
  name?: string | null;
  className?: string;
  style?: CSSProperties;
}) {
  if (face) {
    return (
      <img
        src={faceUrl(face)}
        alt=""
        style={style}
        className={clsx("rounded-full bg-zinc-800 object-cover", className)}
        draggable={false}
        loading="lazy"
        decoding="async"
      />
    );
  }
  const initials = personInitials(name);
  return (
    <span
      style={style}
      aria-hidden="true"
      className={clsx(
        "inline-flex select-none items-center justify-center rounded-full bg-gradient-to-br from-violet-900/70 to-zinc-800 font-semibold text-violet-200",
        className,
      )}
    >
      {initials !== "?" ? initials : <User className="size-1/2 opacity-70" />}
    </span>
  );
}

type Mark = "all" | "some" | "none";

/** Add/remove people on one or more videos, or create a new person by name. */
export function PersonPicker({ items, x, y, onClose }: { items: CardItem[]; x: number; y: number; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: allPeople = [] } = useQuery({ queryKey: ["people", "all"], queryFn: api.listPeople });
  const knownIds = useMemo(
    () => items.map((i) => i.videoId ?? i.video?.id ?? null).filter((id): id is number => id != null),
    [items],
  );
  const inVideoQueries = useQueries({
    queries: knownIds.map((id) => ({
      queryKey: ["people", "in-video", id],
      queryFn: () => api.peopleInVideo(id),
    })),
  });
  const [filter, setFilter] = useState("");
  const [overrides, setOverrides] = useState<Record<number, Mark>>({});
  const [busy, setBusy] = useState(false);

  const initial = useMemo(() => {
    const counts = new Map<number, number>();
    for (const q of inVideoQueries) {
      for (const p of q.data ?? []) {
        counts.set(p.personId, (counts.get(p.personId) ?? 0) + 1);
      }
    }
    return counts;
  }, [inVideoQueries]);

  const markOf = (id: number): Mark => {
    if (overrides[id]) return overrides[id];
    const n = initial.get(id) ?? 0;
    return n === 0 ? "none" : n >= items.length ? "all" : "some";
  };

  // Show named people plus anyone already in the selected video(s); checked people first.
  const candidates = useMemo(() => {
    const byId = new Map<number, Person>();
    for (const p of allPeople) {
      if (!p.hidden && (p.name || initial.has(p.id))) byId.set(p.id, p);
    }
    for (const q of inVideoQueries) {
      for (const vp of q.data ?? []) {
        if (!byId.has(vp.personId)) {
          byId.set(vp.personId, {
            id: vp.personId,
            name: vp.name,
            hidden: false,
            videos: 1,
            faces: 0,
            cover: vp.face,
          });
        }
      }
    }
    return [...byId.values()].sort((a, b) => {
      const ma = (initial.get(a.id) ?? 0) > 0 ? 0 : 1;
      const mb = (initial.get(b.id) ?? 0) > 0 ? 0 : 1;
      if (ma !== mb) return ma - mb;
      if (a.name && b.name) return a.name.localeCompare(b.name);
      if (a.name) return -1;
      if (b.name) return 1;
      return b.videos - a.videos;
    });
  }, [allPeople, inVideoQueries, initial]);

  const apply = async (personId: number, next: Mark) => {
    setBusy(true);
    try {
      const ids = await resolveVideoIds(items);
      if (next === "all") await api.addPeopleToVideos(ids, [personId]);
      else await api.removePeopleFromVideos(ids, [personId]);
      setOverrides((o) => ({ ...o, [personId]: next }));
      qc.invalidateQueries({ queryKey: ["people"] });
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    const name = filter.trim();
    if (!name) return;
    setBusy(true);
    try {
      const person = await api.createPerson(name);
      setFilter("");
      await apply(person.id, "all");
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };

  const q = filter.trim().toLowerCase();
  const visible = candidates.filter((p) => personName(p).toLowerCase().includes(q));
  const exact = allPeople.some((p) => p.name?.toLowerCase() === q);

  return (
    <Popover x={x} y={y} onClose={onClose} className="w-64 p-2">
      <div className="mb-1 px-1 text-xs text-subtle">
        People in {items.length === 1 ? `"${items[0].name}"` : `${items.length} videos`}
      </div>
      <div className="relative mb-2">
        <Search className="absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
        <input
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !q) return;
            const match = candidates.find((p) => personName(p).toLowerCase() === q);
            if (match) apply(match.id, markOf(match.id) === "all" ? "none" : "all");
            else create();
          }}
          placeholder="Find or add a person…"
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 py-1.5 pl-7 pr-2 text-sm outline-none focus:border-violet-500"
        />
      </div>
      <div className={clsx("max-h-64 overflow-y-auto", busy && "pointer-events-none opacity-60")}>
        {visible.map((p) => {
          const mark = markOf(p.id);
          return (
            <button
              key={p.id}
              onClick={() => apply(p.id, mark === "all" ? "none" : "all")}
              className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-zinc-800"
            >
              <span
                className={clsx(
                  "flex size-4 shrink-0 items-center justify-center rounded border",
                  mark === "none" ? "border-zinc-600" : "border-violet-500 bg-violet-600 text-white",
                )}
              >
                {mark === "all" && <Check className="size-3" />}
                {mark === "some" && <Minus className="size-3" />}
              </span>
              <PersonAvatar face={p.cover} name={p.name} className="size-6 shrink-0 text-[10px]" />
              <span className={clsx("flex-1 truncate", p.name ? "text-zinc-100" : "text-zinc-400")}>{personName(p)}</span>
              <span className="text-xs text-subtle">{p.videos}</span>
            </button>
          );
        })}
        {q && !exact && (
          <button
            onClick={create}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-violet-300 hover:bg-zinc-800"
          >
            <Plus className="size-4" /> Add "{filter.trim()}"
          </button>
        )}
        {!q && visible.length === 0 && (
          <div className="px-2 py-3 text-center text-xs text-subtle">Type a name to add your first person</div>
        )}
      </div>
    </Popover>
  );
}
