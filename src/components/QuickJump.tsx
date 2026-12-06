import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import {
  BarChart3,
  Copy,
  CornerDownLeft,
  Film,
  Folder,
  HardDrive,
  Home,
  ListChecks,
  ScanSearch,
  Search,
  Settings,
  Sparkles,
  Star,
  Tags,
  Users,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import { folderName, fromLibrary } from "../lib/format";
import { playlistUrl, usePlaylists } from "../lib/watchlist";
import { browseUrl, parentFolder } from "./Sidebar";
import { smartLabelUrl } from "./SmartLabelDialog";
import { playItem } from "./VideoGrid";
import { useVisualFeature } from "../lib/visual";

interface Entry {
  key: string;
  group: string;
  icon: ReactNode;
  label: string;
  detail?: string;
  /** `alt` is Shift+Enter: for videos, open the containing folder instead of playing. */
  run: (alt: boolean) => void;
}

const PER_GROUP = 6;
const icon = (Icon: typeof Home, className = "text-zinc-400") => <Icon className={clsx("size-4 shrink-0", className)} />;

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Ctrl+K: jump to any page, label, smart label, favorite, drive, folder or video by name. */
export function QuickJump({ onClose }: { onClose: () => void }) {
  const visualOn = useVisualFeature();
  const navigate = useNavigate();
  const [text, setText] = useState("");
  const [active, setActive] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const needle = text.trim().toLowerCase();
  const debounced = useDebounced(text.trim(), 150);

  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const { data: smart = [] } = useQuery({ queryKey: ["smart-labels"], queryFn: api.listSmartLabels });
  const { data: playlists = [] } = usePlaylists();
  const { data: favorites = [] } = useQuery({ queryKey: ["favorites"], queryFn: api.listFavorites });
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives });
  const { data: folders = [] } = useQuery({
    queryKey: ["jump-folders", debounced],
    queryFn: () => api.searchFolders(debounced),
    enabled: debounced.length >= 2,
  });
  const { data: videos = [] } = useQuery({
    queryKey: ["search", debounced],
    queryFn: () => api.search(debounced),
    enabled: debounced.length >= 2,
  });

  const go = (to: string) => () => {
    navigate(to);
    onClose();
  };

  const entries = useMemo(() => {
    const matches = (s: string) => !needle || s.toLowerCase().includes(needle);
    const pages: Entry[] = [
      { key: "p-home", group: "Pages", icon: icon(Home), label: "Home", run: go("/") },
      { key: "p-labels", group: "Pages", icon: icon(Tags), label: "Labels", run: go("/labels") },
      { key: "p-watch", group: "Pages", icon: icon(ListChecks), label: "Watchlist", run: go("/watchlist") },
      ...(visualOn ? [{ key: "p-visual", group: "Pages", icon: icon(ScanSearch), label: "Visual search", run: go("/visual") }] : []),
      { key: "p-people", group: "Pages", icon: icon(Users), label: "People", run: go("/people") },
      { key: "p-dupes", group: "Pages", icon: icon(Copy), label: "Duplicates", run: go("/duplicates") },
      { key: "p-drives", group: "Pages", icon: icon(HardDrive), label: "Drives", run: go("/drives") },
      { key: "p-stats", group: "Pages", icon: icon(BarChart3), label: "Stats", run: go("/stats") },
      { key: "p-search", group: "Pages", icon: icon(Search), label: "All library videos", run: go("/search?q=") },
      { key: "p-settings", group: "Pages", icon: icon(Settings), label: "Settings", run: go("/settings") },
    ].filter((e) => matches(e.label));
    const groups: Entry[][] = [
      pages,
      playlists
        .filter((p) => !p.isDefault && matches(p.name))
        .map((p) => ({
          key: `pl-${p.id}`,
          group: "Playlists",
          icon: icon(ListChecks, "text-violet-400"),
          label: p.name,
          detail: `${p.itemCount}`,
          run: go(playlistUrl(p.id)),
        })),
      smart
        .filter((s) => matches(s.name))
        .map((s) => ({
          key: `s-${s.id}`,
          group: "Smart labels",
          icon: <Sparkles className="size-4 shrink-0" style={{ color: s.color }} />,
          label: s.name,
          detail: `${s.count}`,
          run: go(smartLabelUrl(s)),
        })),
      tags
        .filter((t) => matches(t.name))
        .map((t) => ({
          key: `t-${t.id}`,
          group: "Labels",
          icon: <span className="ml-1 mr-0.5 size-2.5 shrink-0 rounded-full" style={{ backgroundColor: t.color }} />,
          label: t.name,
          detail: `${t.count}`,
          run: go(`/labels/${t.id}`),
        })),
      favorites
        .filter((f) => matches(f.label) || matches(f.path))
        .map((f) => ({
          key: `f-${f.id}`,
          group: "Favorites",
          icon: icon(Star, "fill-amber-400/80 text-amber-400/80"),
          label: f.label,
          detail: f.path,
          run: go(browseUrl(f.path)),
        })),
      drives
        .filter((d) => matches(d.label) || matches(d.path))
        .map((d) => ({
          key: `d-${d.path}`,
          group: "Drives",
          icon: icon(HardDrive),
          label: `${d.label} (${d.path.slice(0, 2)})`,
          run: go(browseUrl(d.path)),
        })),
      needle
        ? folders.map((p) => ({
            key: `fo-${p}`,
            group: "Folders",
            icon: icon(Folder, "fill-amber-400/20 text-amber-400/80"),
            label: folderName(p),
            detail: parentFolder(p),
            run: go(browseUrl(p)),
          }))
        : [],
      needle
        ? videos.map((v) => ({
            key: `v-${v.id}`,
            group: "Videos",
            icon: icon(Film),
            label: v.filename,
            detail: v.path ? folderName(parentFolder(v.path)) : undefined,
            run: (alt: boolean) => {
              if (alt && v.path) navigate(browseUrl(parentFolder(v.path), v.path));
              else playItem(fromLibrary(v));
              onClose();
            },
          }))
        : [],
    ];
    return groups.flatMap((g) => g.slice(0, PER_GROUP));
  }, [needle, tags, smart, playlists, favorites, drives, folders, videos, visualOn]);

  useEffect(() => setActive(0), [needle]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((a) => Math.min(a + 1, entries.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((a) => Math.max(a - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      entries[active]?.run(e.shiftKey);
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  let lastGroup = "";
  return createPortal(
    <div
      data-overlay
      className="animate-backdrop-in fixed inset-0 z-50 flex justify-center bg-black/60 px-4 pt-[12vh] backdrop-blur-xs"
      onMouseDown={onClose}
    >
      <div
        className="animate-overlay-in surface-overlay flex h-fit max-h-[70vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-zinc-700/80 bg-zinc-900/95 backdrop-blur-xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 border-b border-zinc-800/90 px-4">
          <Search className="size-4 text-violet-400" />
          <input
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKey}
            placeholder="Jump to a folder, label, video or page…"
            className="w-full bg-transparent py-3.5 text-sm text-zinc-100 outline-none placeholder:text-subtle"
          />
          <kbd className="shrink-0 rounded-md border border-zinc-700/80 bg-zinc-800/80 px-1.5 py-0.5 font-mono text-[11px] text-subtle">
            Esc
          </kbd>
        </div>
        <div ref={listRef} className="overflow-y-auto p-1.5">
          {entries.length === 0 && (
            <div className="px-4 py-8 text-center text-sm text-subtle">
              {needle.length === 1 ? "Keep typing…" : "Nothing matches"}
            </div>
          )}
          {entries.map((e, i) => {
            const header = e.group !== lastGroup ? e.group : null;
            lastGroup = e.group;
            return (
              <div key={e.key}>
                {header && <div className="px-3 pb-1 pt-2.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">{header}</div>}
                <button
                  data-index={i}
                  onMouseMove={() => setActive(i)}
                  onClick={(ev) => e.run(ev.shiftKey)}
                  className={clsx(
                    "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors",
                    i === active ? "bg-violet-600/20 text-zinc-50 ring-1 ring-inset ring-violet-500/30" : "text-zinc-300",
                  )}
                >
                  {e.icon}
                  <span className="min-w-0 flex-1 truncate">{e.label}</span>
                  {e.detail && <span className="max-w-[45%] shrink-0 truncate text-xs text-subtle">{e.detail}</span>}
                  {i === active && <CornerDownLeft className="size-3.5 shrink-0 text-violet-300" />}
                </button>
              </div>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-zinc-800/90 bg-zinc-950/40 px-4 py-2 text-xs text-subtle">
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-zinc-700/80 bg-zinc-800/80 px-1 font-mono text-[11px] text-zinc-300">↑↓</kbd> move
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-zinc-700/80 bg-zinc-800/80 px-1 font-mono text-[11px] text-zinc-300">Enter</kbd> open / play
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-zinc-700/80 bg-zinc-800/80 px-1 font-mono text-[11px] text-zinc-300">Shift+Enter</kbd> show in folder
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
