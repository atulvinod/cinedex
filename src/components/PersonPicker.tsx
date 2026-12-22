import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Loader2, Minus, Plus, Search, User, X } from "lucide-react";
import { useMemo, useState, type CSSProperties } from "react";
import { api, resolveVideoIds } from "../api";
import type { CardItem, Person } from "../api/types";
import { faceUrl, personInitials, personName } from "../lib/faces";
import { toastError, useUi } from "../store";
import { Button, Modal, Popover } from "./ui";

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
            tags: [],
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

/** Tag every video in one or more folders with one or more people (existing or newly created). */
export function TagPeopleFoldersDialog({
  folders,
  defaultRecursive = true,
  onDone,
  onClose,
}: {
  folders: string[];
  defaultRecursive?: boolean;
  onDone?: () => void;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const { data: allPeople = [] } = useQuery({ queryKey: ["people", "all"], queryFn: api.listPeople });
  const [filter, setFilter] = useState("");
  const [chosen, setChosen] = useState<number[]>([]);
  const [newNames, setNewNames] = useState<string[]>([]);
  const [recursive, setRecursive] = useState(defaultRecursive);
  const [busy, setBusy] = useState(false);

  const candidates = useMemo(
    () =>
      allPeople
        .filter((p) => !p.hidden && p.name)
        .sort((a, b) => a.name!.localeCompare(b.name!)),
    [allPeople],
  );

  const q = filter.trim().toLowerCase();
  const visible = useMemo(
    () => candidates.filter((p) => personName(p).toLowerCase().includes(q)),
    [candidates, q],
  );
  const exactExisting = allPeople.some((p) => p.name?.toLowerCase() === q);
  const exactPending = newNames.some((n) => n.toLowerCase() === q);

  const toggle = (id: number) =>
    setChosen((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const queueNew = () => {
    const trimmed = filter.trim();
    if (!trimmed || exactExisting || exactPending) return;
    setNewNames((cur) => [...cur, trimmed]);
    setFilter("");
  };

  const canApply = chosen.length > 0 || newNames.length > 0 || (!!q && !exactExisting && !exactPending);

  const run = async () => {
    if (!canApply || busy) return;
    setBusy(true);
    try {
      let ids = [...chosen];
      const toCreate = [...newNames];
      if (!chosen.length && !newNames.length && filter.trim() && !exactExisting) {
        toCreate.push(filter.trim());
      }
      for (const name of toCreate) {
        const created = await api.createPerson(name);
        if (!ids.includes(created.id)) ids.push(created.id);
      }
      const n = await api.addPeopleToFolders(folders, ids, recursive);
      const selectedLabels = [
        ...chosen.map((id) => candidates.find((p) => p.id === id)?.name).filter((x): x is string => !!x),
        ...toCreate,
      ];
      const who =
        selectedLabels.length === 1
          ? ` with ${selectedLabels[0]}`
          : selectedLabels.length > 1
            ? ` with ${selectedLabels.length} people`
            : "";
      toast(n ? `Tagged ${n} video${n === 1 ? "" : "s"}${who}` : "No videos found to tag");
      qc.invalidateQueries();
      onDone?.();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={
        folders.length === 1
          ? "Tag every video in this folder with people"
          : `Tag every video in ${folders.length} folders with people`
      }
      onClose={onClose}
    >
      <div className="mb-3 max-h-20 overflow-y-auto text-xs text-subtle">
        {folders.map((f) => (
          <div key={f} className="truncate" title={f}>
            {f}
          </div>
        ))}
      </div>

      {(chosen.length > 0 || newNames.length > 0) && (
        <div className="mb-2.5 flex flex-wrap gap-1.5">
          {chosen.map((id) => {
            const p = candidates.find((c) => c.id === id);
            if (!p) return null;
            return (
              <span
                key={id}
                className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/50 bg-violet-600/20 py-0.5 pl-1 pr-2 text-xs text-violet-100"
              >
                <PersonAvatar face={p.cover} name={p.name} className="size-4 shrink-0 text-[9px]" />
                <span>{personName(p)}</span>
                <button
                  type="button"
                  onClick={() => toggle(id)}
                  className="min-h-0 min-w-0 rounded-full p-0.5 text-violet-300 hover:bg-violet-500/30 hover:text-white"
                  aria-label={`Remove ${personName(p)}`}
                >
                  <X className="size-3" />
                </button>
              </span>
            );
          })}
          {newNames.map((name) => (
            <span
              key={name}
              className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/50 bg-violet-600/20 py-0.5 pl-2.5 pr-2 text-xs text-violet-100"
            >
              <span>{name}</span>
              <span className="text-[10px] text-violet-300">new</span>
              <button
                type="button"
                onClick={() => setNewNames((cur) => cur.filter((x) => x !== name))}
                className="min-h-0 min-w-0 rounded-full p-0.5 text-violet-300 hover:bg-violet-500/30 hover:text-white"
                aria-label={`Remove ${name}`}
              >
                <X className="size-3" />
              </button>
            </span>
          ))}
        </div>
      )}

      <div className="relative mb-2">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
        <input
          autoFocus
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || !q) return;
            e.preventDefault();
            const match = candidates.find((p) => personName(p).toLowerCase() === q);
            if (match) {
              toggle(match.id);
              setFilter("");
            } else {
              queueNew();
            }
          }}
          placeholder="Find or add a person…"
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 py-1.5 pl-8 pr-2.5 text-sm outline-none focus:border-violet-500"
        />
      </div>

      <div className="mb-3 max-h-56 overflow-y-auto rounded-lg border border-zinc-800/80 bg-zinc-950/40 p-1">
        {visible.map((p) => {
          const on = chosen.includes(p.id);
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => toggle(p.id)}
              className={clsx(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors",
                on ? "bg-violet-600/20 text-zinc-50" : "text-zinc-200 hover:bg-zinc-800/80",
              )}
            >
              <span
                className={clsx(
                  "flex size-4 shrink-0 items-center justify-center rounded border",
                  on ? "border-violet-500 bg-violet-600 text-white" : "border-zinc-600",
                )}
              >
                {on && <Check className="size-3" />}
              </span>
              <PersonAvatar face={p.cover} name={p.name} className="size-6 shrink-0 text-[10px]" />
              <span className="flex-1 truncate">{personName(p)}</span>
              <span className="text-xs text-subtle">{p.videos}</span>
            </button>
          );
        })}
        {q && !exactExisting && !exactPending && (
          <button
            type="button"
            onClick={queueNew}
            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-violet-300 hover:bg-zinc-800/80"
          >
            <Plus className="size-4" /> Add "{filter.trim()}"
          </button>
        )}
        {!q && visible.length === 0 && (
          <div className="px-2 py-4 text-center text-xs text-subtle">Type a name to add your first person</div>
        )}
      </div>

      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input
          type="checkbox"
          checked={recursive}
          onChange={(e) => setRecursive(e.target.checked)}
          className="accent-violet-500"
        />
        Include subfolders
      </label>

      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || !canApply} onClick={run}>
          {busy && <Loader2 className="size-4 animate-spin" />} {busy ? "Tagging…" : "Apply"}
        </Button>
      </div>
    </Modal>
  );
}
