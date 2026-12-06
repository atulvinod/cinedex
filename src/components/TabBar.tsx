import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getCurrentWindow } from "@tauri-apps/api/window";
import clsx from "clsx";
import {
  BarChart3,
  Copy,
  Folder,
  HardDrive,
  Home as HomeIcon,
  ListChecks,
  Menu,
  Minus,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  ScanSearch,
  Search,
  Settings,
  Sparkles,
  Square,
  Tags,
  Users,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { parsePath } from "react-router-dom";
import { api } from "../api";
import type { Drive, Person, Playlist, SmartLabel, TagWithCount } from "../api/types";
import { personName } from "../lib/faces";
import { folderName } from "../lib/format";
import { DEFAULT_PLAYLIST_ID, usePlaylists } from "../lib/watchlist";
import { useUi } from "../store";
import { currentEntryOf, useTabs, type Tab } from "../tabs";
import { PersonAvatar } from "./PersonPicker";
import { BrandMark, ContextMenu, type MenuItem } from "./ui";

interface TabMeta {
  title: string;
  tooltip: string;
  icon: ReactNode;
}

function resolveTabMeta(
  url: string,
  drives: Drive[],
  tags: TagWithCount[],
  smartLabels: SmartLabel[],
  peopleMap: Map<number, Person>,
  playlists: Playlist[],
): TabMeta {
  const { pathname = "/", search = "" } = parsePath(url);
  const params = new URLSearchParams(search);

  if (pathname === "/") {
    return { title: "Home", tooltip: "Home", icon: <HomeIcon className="size-3.5 shrink-0 text-violet-400" /> };
  }
  if (pathname === "/browse") {
    const raw = params.get("path") ?? "";
    if (!raw) {
      return { title: "Browse", tooltip: "Browse", icon: <Folder className="size-3.5 shrink-0 text-amber-400" /> };
    }
    const isRoot = /^[A-Za-z]:\\?$/.test(raw);
    if (isRoot) {
      const letter = raw.slice(0, 2).toUpperCase();
      const drive = drives.find((d) => d.path.slice(0, 2).toUpperCase() === letter);
      const label = drive ? `${drive.label} (${letter})` : letter;
      return { title: label, tooltip: raw, icon: <HardDrive className="size-3.5 shrink-0 text-zinc-400" /> };
    }
    const name = folderName(raw);
    return { title: name || raw, tooltip: raw, icon: <Folder className="size-3.5 shrink-0 text-amber-400/90" /> };
  }
  if (pathname === "/watchlist") {
    const rawId = Number(params.get("list") ?? DEFAULT_PLAYLIST_ID);
    const pl = Number.isFinite(rawId) ? playlists.find((p) => p.id === rawId) : undefined;
    const title = pl?.name ?? "Watchlist";
    return { title, tooltip: title, icon: <ListChecks className="size-3.5 shrink-0 text-violet-400" /> };
  }
  if (pathname === "/people") {
    return { title: "People", tooltip: "People", icon: <Users className="size-3.5 shrink-0 text-violet-300" /> };
  }
  if (pathname.startsWith("/people/")) {
    const id = Number(pathname.slice("/people/".length));
    const person = Number.isFinite(id) ? peopleMap.get(id) : undefined;
    const label = person ? personName(person) : Number.isFinite(id) ? `Person ${id}` : "Person";
    return {
      title: label,
      tooltip: label,
      icon: person ? (
        <PersonAvatar face={person.cover} name={person.name} className="size-4 shrink-0 text-[9px]" />
      ) : (
        <Users className="size-3.5 shrink-0 text-violet-300" />
      ),
    };
  }
  if (pathname === "/labels") {
    return { title: "Labels", tooltip: "Labels", icon: <Tags className="size-3.5 shrink-0 text-violet-400" /> };
  }
  if (pathname.startsWith("/labels/")) {
    const id = Number(pathname.slice("/labels/".length));
    const tag = tags.find((t) => t.id === id);
    return {
      title: tag?.name ?? "Label",
      tooltip: tag?.name ?? "Label",
      icon: tag ? (
        <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: tag.color }} />
      ) : (
        <Tags className="size-3.5 shrink-0 text-violet-400" />
      ),
    };
  }
  if (pathname === "/search") {
    const smartId = Number(params.get("smart"));
    if (smartId) {
      const s = smartLabels.find((x) => x.id === smartId);
      if (s) {
        return {
          title: s.name,
          tooltip: `${s.name} — ${s.query}`,
          icon: <Sparkles className="size-3.5 shrink-0" style={{ color: s.color }} />,
        };
      }
    }
    const q = (params.get("q") ?? "").trim();
    return {
      title: q ? q : "Search",
      tooltip: q ? `Search: ${q}` : "Search",
      icon: <Search className="size-3.5 shrink-0 text-violet-400" />,
    };
  }
  if (pathname === "/visual") {
    const q = (params.get("q") ?? "").trim();
    return {
      title: q ? `Visual: ${q}` : "Visual search",
      tooltip: q ? `Visual search: ${q}` : "Visual search",
      icon: <ScanSearch className="size-3.5 shrink-0 text-violet-400" />,
    };
  }
  if (pathname === "/stats") {
    return { title: "Stats", tooltip: "Stats", icon: <BarChart3 className="size-3.5 shrink-0 text-violet-400" /> };
  }
  if (pathname === "/drives") {
    return { title: "Drives", tooltip: "Drives", icon: <HardDrive className="size-3.5 shrink-0 text-zinc-400" /> };
  }
  if (pathname === "/duplicates") {
    return { title: "Duplicates", tooltip: "Duplicates", icon: <Copy className="size-3.5 shrink-0 text-zinc-400" /> };
  }
  if (pathname === "/settings") {
    return { title: "Settings", tooltip: "Settings", icon: <Settings className="size-3.5 shrink-0 text-zinc-400" /> };
  }
  return { title: "Cinedex", tooltip: url, icon: <HomeIcon className="size-3.5 shrink-0 text-violet-400" /> };
}

/** Custom Windows-style minimize / maximize / close buttons for the frameless titlebar. */
function WindowControls() {
  const [maximized, setMaximized] = useState(false);
  const [available, setAvailable] = useState(true);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    try {
      const win = getCurrentWindow();
      const sync = () => win.isMaximized().then(setMaximized).catch(() => {});
      sync();
      win.onResized(sync).then((fn) => (unlisten = fn)).catch(() => {});
    } catch {
      setAvailable(false);
    }
    return () => unlisten?.();
  }, []);

  if (!available) return null;
  const win = () => getCurrentWindow();
  const btn =
    "flex h-full w-11 items-center justify-center text-zinc-400 transition-colors hover:bg-zinc-800/90 hover:text-zinc-100";

  return (
    <div className="flex h-full shrink-0 items-stretch border-l border-zinc-800/90">
      <button type="button" onClick={() => win().minimize()} className={btn} title="Minimize" aria-label="Minimize">
        <Minus className="size-4" />
      </button>
      <button
        type="button"
        onClick={() => win().toggleMaximize()}
        className={btn}
        title={maximized ? "Restore" : "Maximize"}
        aria-label={maximized ? "Restore" : "Maximize"}
      >
        {maximized ? <Copy className="size-3.5 -scale-x-100" /> : <Square className="size-3.5" />}
      </button>
      <button
        type="button"
        onClick={() => win().close()}
        className="flex h-full w-11 items-center justify-center text-zinc-400 transition-colors hover:bg-red-600 hover:text-white"
        title="Close"
        aria-label="Close"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}

/**
 * Full-width Windows 11 File Explorer–style top tab strip integrated into the frameless titlebar:
 * brand/menu on the left, pinned & normal tabs + '+' button, drag region, and window controls.
 */
export function TabBar() {
  const tabs = useTabs((s) => s.tabs);
  const activeId = useTabs((s) => s.activeId);
  const closedCount = useTabs((s) => s.closedStack.length);
  const activateTab = useTabs((s) => s.activateTab);
  const openTab = useTabs((s) => s.openTab);
  const closeTab = useTabs((s) => s.closeTab);
  const duplicateTab = useTabs((s) => s.duplicateTab);
  const togglePinTab = useTabs((s) => s.togglePinTab);
  const closeOtherTabs = useTabs((s) => s.closeOtherTabs);
  const closeTabsToRight = useTabs((s) => s.closeTabsToRight);
  const reopenClosedTab = useTabs((s) => s.reopenClosedTab);
  const reorderTab = useTabs((s) => s.reorderTab);

  const sidebarPinned = useUi((s) => s.sidebarPinned);
  const setSidebarOpen = useUi((s) => s.setSidebarOpen);

  // Pull display names for drive roots, labels, smart labels, and people from React Query.
  const qc = useQueryClient();
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives, staleTime: 15_000 });
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags, staleTime: 30_000 });
  const { data: smartLabels = [] } = useQuery({
    queryKey: ["smart-labels"],
    queryFn: api.listSmartLabels,
    staleTime: 30_000,
  });
  const { data: playlists = [] } = usePlaylists();

  // Only query the people list if any open tab is a /people/:id route.
  const hasPersonTab = tabs.some((t) => currentEntryOf(t).url.startsWith("/people/"));
  const { data: peopleList = [] } = useQuery({
    queryKey: ["people", "all"],
    queryFn: api.listPeople,
    enabled: hasPersonTab,
    staleTime: 60_000,
  });

  const peopleMap = new Map<number, Person>();
  for (const p of peopleList) peopleMap.set(p.id, p);
  // Also pick up any freshly loaded single-person cache entries.
  for (const t of tabs) {
    const url = currentEntryOf(t).url;
    if (url.startsWith("/people/")) {
      const id = Number(parsePath(url).pathname?.slice("/people/".length));
      if (Number.isFinite(id) && !peopleMap.has(id)) {
        const cached = qc.getQueryData<Person | null>(["people", "one", id]);
        if (cached) peopleMap.set(id, cached);
      }
    }
  }

  const stripRef = useRef<HTMLDivElement>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropIdx, setDropIdx] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; tab: Tab } | null>(null);

  // Keep the active tab scrolled into view when switching or opening tabs.
  useEffect(() => {
    const el = stripRef.current?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(activeId)}"]`);
    el?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeId, tabs.length]);

  const tabMenuItems = (tab: Tab): MenuItem[] => {
    const idx = tabs.findIndex((t) => t.id === tab.id);
    const hasOthers = tabs.some((t) => t.id !== tab.id && !t.pinned);
    const hasRight = tabs.some((t, i) => i > idx && !t.pinned);
    return [
      { label: "Duplicate tab", icon: <Copy className="size-3.5" />, onClick: () => duplicateTab(tab.id) },
      {
        label: tab.pinned ? "Unpin tab" : "Pin tab",
        icon: tab.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />,
        onClick: () => togglePinTab(tab.id),
      },
      { separator: true, label: "" },
      { label: "Close tab", icon: <X className="size-3.5" />, onClick: () => closeTab(tab.id) },
      { label: "Close other tabs", disabled: !hasOthers, onClick: () => closeOtherTabs(tab.id) },
      { label: "Close tabs to the right", disabled: !hasRight, onClick: () => closeTabsToRight(tab.id) },
      { separator: true, label: "" },
      {
        label: "Reopen closed tab",
        icon: <RotateCcw className="size-3.5" />,
        disabled: closedCount === 0,
        onClick: () => reopenClosedTab(),
      },
    ];
  };

  return (
    <div
      data-tauri-drag-region
      className="flex h-10 shrink-0 items-stretch bg-zinc-950 select-none"
    >
      {/* Left: Floating sidebar menu toggle (when unpinned) + Cinedex brand */}
      <div
        data-tauri-drag-region
        className="flex shrink-0 items-center gap-2 border-b border-zinc-800/90 pl-3 pr-3"
      >
        {!sidebarPinned && (
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="flex size-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-zinc-800/90 hover:text-zinc-100"
            title="Open the sidebar (Ctrl+B)"
            aria-label="Open the sidebar"
          >
            <Menu className="size-4" />
          </button>
        )}
        <div data-tauri-drag-region className="flex items-center gap-2">
          <BrandMark size="sm" />
          <span className="text-[13px] font-semibold tracking-tight text-zinc-100">Cinedex</span>
        </div>
      </div>

      {/* Scrollable tab strip + '+' button: full-height to the very top edge for effortless maximized clicking */}
      <div
        ref={stripRef}
        role="tablist"
        aria-label="Open tabs"
        onWheel={(e) => {
          const el = stripRef.current;
          if (!el || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
          if (el.scrollWidth > el.clientWidth) {
            el.scrollLeft += e.deltaY;
          }
        }}
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (dragId && dropIdx != null) {
            const fromIdx = tabs.findIndex((t) => t.id === dragId);
            const target = dropIdx > fromIdx ? dropIdx - 1 : dropIdx;
            reorderTab(dragId, target);
          }
          setDragId(null);
          setDropIdx(null);
        }}
        className="no-scrollbar flex h-full min-w-0 items-stretch overflow-x-auto"
      >
        {tabs.map((tab, i) => {
          const active = tab.id === activeId;
          const entry = currentEntryOf(tab);
          const meta = resolveTabMeta(entry.url, drives, tags, smartLabels, peopleMap, playlists);
          return (
            <div
              key={tab.id}
              data-tab-id={tab.id}
              role="tab"
              aria-selected={active}
              draggable
              onDragStart={(e) => {
                setDragId(tab.id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => {
                setDragId(null);
                setDropIdx(null);
              }}
              onDragOver={(e) => {
                e.preventDefault();
                if (!dragId || dragId === tab.id) return;
                const r = e.currentTarget.getBoundingClientRect();
                const before = e.clientX < r.left + r.width / 2;
                setDropIdx(before ? i : i + 1);
              }}
              onMouseDown={(e) => {
                if (e.button === 0) activateTab(tab.id);
                else if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => {
                if (e.button !== 1) return;
                e.preventDefault();
                e.stopPropagation();
                if (!tab.pinned) closeTab(tab.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({ x: e.clientX, y: e.clientY, tab });
              }}
              title={tab.pinned ? `${meta.tooltip} (Pinned)` : meta.tooltip}
              className={clsx(
                "group relative flex h-full shrink-0 cursor-pointer items-center gap-1.5 border-r border-zinc-800/60 text-xs transition-colors",
                i === 0 && "border-l border-l-zinc-800/60",
                tab.pinned ? "w-10 justify-center px-0" : "min-w-[120px] max-w-[210px] pl-3 pr-2",
                active
                  ? "border-b border-b-zinc-900 border-x-zinc-800 bg-zinc-900 text-zinc-50 shadow-[inset_0_2px_0_var(--color-violet-500)]"
                  : "border-b border-b-zinc-800/90 text-zinc-400 hover:bg-zinc-900/60 hover:text-zinc-200",
                dragId === tab.id && "opacity-45",
              )}
            >
              {dragId != null && dropIdx === i && (
                <span className="pointer-events-none absolute -left-0.5 inset-y-1 z-20 w-0.5 rounded-full bg-violet-400" />
              )}
              {dragId != null && dropIdx === tabs.length && i === tabs.length - 1 && (
                <span className="pointer-events-none absolute -right-0.5 inset-y-1 z-20 w-0.5 rounded-full bg-violet-400" />
              )}
              {meta.icon}
              {!tab.pinned && <span className="min-w-0 flex-1 truncate font-medium">{meta.title}</span>}
              {!tab.pinned && (
                <button
                  type="button"
                  onMouseDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  title="Close tab (Ctrl+W)"
                  aria-label={`Close ${meta.title}`}
                  className={clsx(
                    "flex size-5 min-h-0 min-w-0 shrink-0 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-700/80 hover:text-zinc-50",
                    active ? "opacity-85 hover:opacity-100" : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
                  )}
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          );
        })}

        <button
          type="button"
          onClick={() => openTab("/")}
          title="New tab (Ctrl+T)"
          aria-label="New tab"
          className="flex h-full w-10 shrink-0 items-center justify-center border-b border-zinc-800/90 text-zinc-400 transition-colors hover:bg-zinc-800/70 hover:text-zinc-100"
        >
          <Plus className="size-4" />
        </button>
      </div>

      {/* Empty draggable titlebar space */}
      <div data-tauri-drag-region className="min-w-8 flex-1 self-stretch border-b border-zinc-800/90" />

      {/* Right: DEV badge + WindowControls */}
      <div className="flex h-full shrink-0 items-center border-b border-zinc-800/90">
        {import.meta.env.DEV && (
          <span
            className="mr-2 rounded-md border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-xs font-bold tracking-wider text-amber-300"
            title="Development build (npm run tauri dev). The installed app doesn't show this."
          >
            DEV
          </span>
        )}
        <WindowControls />
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={tabMenuItems(menu.tab)} onClose={() => setMenu(null)} />}
    </div>
  );
}
