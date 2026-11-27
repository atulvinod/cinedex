import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { Check, Filter, Merge, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import type { Person } from "../api/types";
import { faceUrl, personName } from "../lib/faces";
import { toastError } from "../store";
import { PersonAvatar } from "./PersonPicker";
import { matchesFilter } from "./QuickFilter";

/** Most candidates drawn at once; the name filter narrows the rest. */
const SHOWN = 120;

function likeness(similarity: number): { label: string; strong: boolean } | null {
  if (similarity >= 0.6) return { label: "Very likely", strong: true };
  if (similarity >= 0.5) return { label: "Likely", strong: false };
  if (similarity >= 0.4) return { label: "Possibly", strong: false };
  return null;
}

/**
 * Pick the people who are really `person`; their videos all end up under one person. An unnamed
 * person merged with a named one goes under the named one, so names (and their pages) stay put.
 */
export function MergePeopleDialog({ person, onClose, onMerged }: { person: Person; onClose: () => void; onMerged?: (into: number) => void }) {
  const qc = useQueryClient();
  const [tab, setTab] = useState<"alike" | "az">("alike");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<Map<number, Person>>(new Map());
  const [busy, setBusy] = useState(false);
  const { data: alike = [], isLoading: loadingAlike } = useQuery({ queryKey: ["people", "alike", person.id], queryFn: () => api.similarPeople(person.id) });
  const { data: everyone = [] } = useQuery({ queryKey: ["people", "all"], queryFn: api.listPeople, enabled: tab === "az" });
  const { data: appearances = [] } = useQuery({ queryKey: ["people", "appearances", person.id], queryFn: () => api.personAppearances(person.id) });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const name = personName(person);
  const candidates: { person: Person; similarity: number | null }[] =
    tab === "alike"
      ? alike.map((a) => ({ person: a.person, similarity: a.similarity }))
      : everyone
          .filter((p) => p.id !== person.id)
          .sort((a, b) => (a.name && b.name ? a.name.localeCompare(b.name) : a.name ? -1 : b.name ? 1 : b.videos - a.videos))
          .map((p) => ({ person: p, similarity: null }));
  const filtered = query ? candidates.filter((c) => matchesFilter(personName(c.person), query)) : candidates;

  const toggle = (p: Person) =>
    setPicked((m) => {
      const next = new Map(m);
      if (next.has(p.id)) next.delete(p.id);
      else next.set(p.id, p);
      return next;
    });

  const merge = async () => {
    const chosen = [...picked.values()];
    const into = person.name ? person.id : (chosen.find((p) => p.name)?.id ?? person.id);
    const others = [person.id, ...chosen.map((p) => p.id)].filter((id) => id !== into);
    setBusy(true);
    try {
      await api.mergePeople(into, others);
      await qc.invalidateQueries({ queryKey: ["people"] });
      onMerged?.(into);
      onClose();
    } catch (e) {
      toastError(e);
      setBusy(false);
    }
  };

  return createPortal(
    <div data-overlay className="animate-backdrop-in fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-6 backdrop-blur-xs" onMouseDown={onClose}>
      <div
        role="dialog"
        aria-label={`Merge people into ${name}`}
        onMouseDown={(e) => e.stopPropagation()}
        className="animate-overlay-in surface-overlay flex h-[min(760px,100%)] w-[min(1080px,100%)] flex-col overflow-hidden rounded-2xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-xl"
      >
        <div className="flex items-center gap-3.5 border-b border-zinc-800 px-5 py-4">
          <PersonAvatar face={person.cover} name={person.name} className="size-12 shrink-0 text-sm ring-2 ring-violet-500/70 ring-offset-2 ring-offset-zinc-900" />
          <div className="min-w-0 flex-1">
            <div className="truncate text-[17px] font-semibold text-zinc-50">{person.name ? `Merge into ${name}` : `Who else is ${name}?`}</div>
            <div className="text-[13px] text-zinc-400">
              Pick everyone who is really {person.name ? name : "this person"}. Their videos all end up in one place.
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100">
            <X className="size-5" />
          </button>
        </div>

        <div className="grid min-h-0 flex-1 grid-cols-[240px_1fr]">
          <aside className="flex flex-col gap-3 overflow-y-auto border-r border-zinc-800 px-5 py-5">
            <div className="text-xs font-semibold uppercase tracking-wider text-zinc-400">{name} so far</div>
            <div className="grid grid-cols-3 gap-1.5">
              {appearances.filter((a) => a.face).slice(0, 9).map((a) => (
                <img key={a.id} src={faceUrl(a.face)} className="aspect-square w-full rounded-lg object-cover" draggable={false} loading="lazy" />
              ))}
            </div>
            <div className="text-[13px] leading-relaxed text-zinc-400">
              {person.videos} video{person.videos === 1 ? "" : "s"} · {person.faces} faces. Compare these with the faces on the right.
            </div>
          </aside>

          <div className="flex min-h-0 flex-col">
            <div className="flex flex-wrap items-center gap-3 px-5 py-3.5">
              <div role="tablist" className="flex gap-1 rounded-[10px] border border-zinc-800 bg-zinc-950 p-[3px]">
                {(
                  [
                    ["alike", "Look most alike"],
                    ["az", "Everyone A–Z"],
                  ] as const
                ).map(([t, label]) => (
                  <button
                    key={t}
                    role="tab"
                    aria-selected={tab === t}
                    onClick={() => setTab(t)}
                    className={clsx(
                      "flex items-center gap-1.5 rounded-[7px] px-3 py-1 text-[13px]",
                      tab === t ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:text-zinc-200",
                    )}
                  >
                    {t === "alike" && <Sparkles className="size-3.5 text-violet-300" />}
                    {label}
                  </button>
                ))}
              </div>
              <label className="relative min-w-[200px] flex-1">
                <Filter className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-subtle" />
                <input
                  autoFocus
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Find by name"
                  className="w-full rounded-lg border border-zinc-700 bg-zinc-950 py-1.5 pl-8 pr-3 text-[13px] text-zinc-100 outline-none placeholder:text-subtle focus:border-violet-500"
                />
              </label>
            </div>
            <div className="grid min-h-0 flex-1 auto-rows-max grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3 overflow-y-auto px-5 pb-5 pt-1">
              {tab === "alike" && loadingAlike && <div className="col-span-full py-16 text-center text-sm text-subtle">Comparing faces…</div>}
              {filtered.slice(0, SHOWN).map(({ person: p, similarity }) => {
                const on = picked.has(p.id);
                const like = similarity != null ? likeness(similarity) : null;
                return (
                  <button
                    key={p.id}
                    aria-pressed={on}
                    onClick={() => toggle(p)}
                    className={clsx(
                      "relative flex flex-col gap-2 rounded-[14px] p-2.5 text-left",
                      on ? "border-2 border-violet-500 bg-violet-950/40" : "border border-zinc-800 bg-zinc-950/60 hover:border-zinc-600",
                    )}
                  >
                    <PersonAvatar face={p.cover} name={p.name} className="aspect-square w-full !rounded-[10px] text-2xl" />
                    {on && (
                      <span className="absolute right-4 top-4 flex size-[22px] items-center justify-center rounded-full bg-violet-500 text-white">
                        <Check className="size-3.5" strokeWidth={3} />
                      </span>
                    )}
                    <span className={clsx("truncate text-[13px]", p.name ? "text-zinc-100" : "text-zinc-300")}>{personName(p)}</span>
                    <span className="-mt-1 flex items-center justify-between gap-1.5 text-xs text-zinc-400">
                      <span>
                        {p.videos} video{p.videos === 1 ? "" : "s"}
                      </span>
                      {like && (
                        <span className={clsx("rounded-full px-2 py-px", like.strong ? "bg-violet-900 text-violet-100" : "bg-zinc-800 text-zinc-300")}>
                          {like.label}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
              {filtered.length > SHOWN && (
                <div className="col-span-full py-2 text-center text-xs text-subtle">
                  {filtered.length - SHOWN} more: type a name to narrow them down
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 border-t border-zinc-800 bg-zinc-950/50 px-5 py-3.5">
          <span className="shrink-0 text-[13px] text-zinc-300">{picked.size ? `${picked.size} selected` : "Nobody selected yet"}</span>
          <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto">
            {[...picked.values()].map((p) => (
              <span key={p.id} className="flex shrink-0 items-center gap-1.5 rounded-full bg-zinc-800 py-0.5 pl-0.5 pr-1 text-xs text-zinc-200">
                <PersonAvatar face={p.cover} name={p.name} className="size-[22px] text-[10px]" />
                {personName(p)}
                <button onClick={() => toggle(p)} aria-label={`Remove ${personName(p)}`} className="rounded-full p-0.5 text-zinc-400 hover:text-zinc-100">
                  <X className="size-3" />
                </button>
              </span>
            ))}
          </div>
          <button onClick={onClose} className="rounded-lg px-3.5 py-2 text-[13px] text-zinc-300 hover:bg-zinc-800">
            Cancel
          </button>
          <button
            disabled={!picked.size || busy}
            onClick={merge}
            className="flex items-center gap-1.5 rounded-lg bg-violet-600 px-4 py-2 text-[13px] font-semibold text-white hover:bg-violet-500 disabled:opacity-40"
          >
            <Merge className="size-4" /> Merge{picked.size ? ` ${picked.size}` : ""} into {person.name ? name : "one person"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
