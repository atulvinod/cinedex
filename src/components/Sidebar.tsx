import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  BarChart3,
  ChevronRight,
  Copy,
  DatabaseBackup,
  ExternalLink,
  ChevronsDownUp,
  Folder,
  FolderOpen,
  HardDrive,
  Home,
  ListChecks,
  Loader2,
  Network,
  Pencil,
  Pin,
  PinOff,
  ScanSearch,
  Users,
  Settings,
  Sparkles,
  Star,
  Tags,
  Trash2,
  Usb,
  Wrench,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { api } from "../api";
import type { Drive, SmartLabel } from "../api/types";
import { folderName } from "../lib/format";
import { DriveSpaceBar } from "./DriveSpace";
import { TagPeopleFoldersDialog } from "./PersonPicker";
import { SmartLabelDialog, smartLabelUrl } from "./SmartLabelDialog";
import { BrandMark, ConfirmDialog, ContextMenu } from "./ui";
import { useWatchlist } from "../lib/watchlist";
import { toastError, useUi } from "../store";
import { handleCtrlNewTab, middleClickTab, useTabs } from "../tabs";
import { useVisualFeature } from "../lib/visual";

/** Folder URL; `select` highlights and scrolls to that file once the folder loads. */

export const browseUrl = (path: string, select?: string) =>
  `/browse?path=${encodeURIComponent(path)}${select ? `&select=${encodeURIComponent(select)}` : ""}`;

/** Parent folder of a Windows file path ("D:\\a\\b.mkv" → "D:\\a", "D:\\b.mkv" → "D:\\"). */
export function parentFolder(path: string): string {
  const i = path.lastIndexOf("\\");
  const parent = i < 0 ? path : path.slice(0, i);
  return /^[A-Za-z]:$/.test(parent) ? `${parent}\\` : parent;
}

function useCurrentFolder() {
  const loc = useLocation();
  return loc.pathname === "/browse" ? new URLSearchParams(loc.search).get("path") : null;
}

function NavItem({ to, icon, label, badge }: { to: string; icon: React.ReactNode; label: string; badge?: number }) {
  return (
    <NavLink
      to={to}
      end
      className={({ isActive }) =>
        clsx(
          "group/nav relative flex h-9 items-center gap-3 rounded-lg px-2.5 text-sm transition-colors",
          isActive
            ? "bg-zinc-800/90 font-medium text-zinc-50 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]"
            : "text-zinc-400 hover:bg-zinc-800/55 hover:text-zinc-200",
        )
      }
    >
      {({ isActive }) => (
        <>
          {isActive && <span className="absolute left-0 top-1/2 h-4 w-[3px] -translate-y-1/2 rounded-r-full bg-violet-400" />}
          <span className={clsx("transition-colors", isActive ? "text-violet-400" : "text-zinc-400 group-hover/nav:text-zinc-200")}>{icon}</span>
          <span className="flex-1">{label}</span>
          {!!badge && (
            <span className="rounded-full bg-violet-600/90 px-1.5 text-xs font-semibold leading-5 tabular-nums text-white shadow-xs">
              {badge}
            </span>
          )}
        </>
      )}
    </NavLink>
  );
}

const sectionKey = (id: string) => `sidebarSection:${id}`;

function readCollapsed(id: string) {
  try {
    return localStorage.getItem(sectionKey(id)) === "collapsed";
  } catch {
    return false;
  }
}

/** Folder nodes listening for "collapse everything" from the Drives heading. */
const collapseAll = new Set<() => void>();

/** A sidebar heading that folds its items away; each section remembers its state. `action`
 *  sits at the right of the heading while the section is open. */
function Section({
  id,
  title,
  count,
  action,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const [collapsed, setCollapsed] = useState(() => readCollapsed(id));
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      if (next) localStorage.setItem(sectionKey(id), "collapsed");
      else localStorage.removeItem(sectionKey(id));
    } catch {
      // Not remembered this time; the toggle still works.
    }
  };
  return (
    <>
      <div className="group mb-1 mt-5 flex items-center gap-1">
        <button
          onClick={toggle}
          aria-expanded={!collapsed}
          title={collapsed ? `Show ${title.toLowerCase()}` : `Hide ${title.toLowerCase()}`}
          className="flex min-w-0 flex-1 items-center gap-1 rounded px-2.5 text-xs font-semibold uppercase tracking-wider text-subtle hover:text-zinc-300"
        >
          <span>{title}</span>
          {collapsed && count != null && <span className="font-normal normal-case tracking-normal text-subtle">{count}</span>}
          <ChevronRight
            className={clsx(
              "ml-auto size-3.5 transition-transform",
              !collapsed && "rotate-90 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100 group-focus-visible:opacity-100",
            )}
          />
        </button>
        {!collapsed && action}
      </div>
      {!collapsed && children}
    </>
  );
}

function FolderNode({
  name,
  path,
  depth,
  icon,
  below,
  onContextMenu,
}: {
  name: string;
  path: string;
  depth: number;
  icon?: React.ReactNode;
  /** Extra line under the name (drives show their used space). */
  below?: React.ReactNode;
  onContextMenu?: (e: React.MouseEvent, path: string) => void;
}) {
  const current = useCurrentFolder();
  const navigate = useNavigate();
  const isAncestor = !!current && current.toLowerCase().startsWith(path.toLowerCase().replace(/\\?$/, "\\"));
  const [expanded, setOpen] = useState(isAncestor);
  // Reveal the current folder in the tree when navigating from elsewhere.
  useEffect(() => {
    if (isAncestor) setOpen(true);
  }, [isAncestor, current]);
  useEffect(() => {
    const close = () => setOpen(false);
    collapseAll.add(close);
    return () => {
      collapseAll.delete(close);
    };
  }, []);
  const { data: children } = useQuery({
    queryKey: ["subfolders", path],
    queryFn: () => api.listSubfolders(path),
    enabled: expanded,
    staleTime: 30_000,
  });
  const active = current?.toLowerCase() === path.toLowerCase();

  return (
    <div>
      <div
        onClick={(e) => {
          const url = browseUrl(path);
          if (handleCtrlNewTab(e, url)) return;
          navigate(url);
        }}
        {...middleClickTab(browseUrl(path))}
        onContextMenu={(e) => {
          if (!onContextMenu) return;
          e.preventDefault();
          onContextMenu(e, path);
        }}
        className={clsx(
          "group cursor-pointer rounded-md py-1 pr-2 text-sm",
          active ? "bg-violet-600/25 text-violet-100" : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200",
        )}
        style={{ paddingLeft: 4 + depth * 14 }}
        title={path}
      >
        <div className="flex items-center gap-1">
        <button
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!expanded);
          }}
          aria-expanded={expanded}
          aria-label={expanded ? `Collapse ${name}` : `Expand ${name}`}
          className={clsx(
            "rounded p-0.5 text-subtle hover:text-zinc-200",
            children && children.length === 0 && "invisible",
          )}
        >
          <ChevronRight className={clsx("size-3.5 transition-transform", expanded && "rotate-90")} />
        </button>
        {icon ?? <Folder className="size-4 shrink-0 text-subtle" />}
        <span className="truncate">{name}</span>
        </div>
        {/* Lines up with the name: chevron (18px) + gap + icon (16px) + gap. */}
        {below && <div className="mt-1 pl-[42px]">{below}</div>}
      </div>
      {expanded && children?.map((c) => <FolderNode key={c.path} name={c.name} path={c.path} depth={depth + 1} onContextMenu={onContextMenu} />)}
    </div>
  );
}

function driveIcon(d: Drive) {
  const cls = "size-4 shrink-0 text-subtle";
  if (d.kind === "removable") return <Usb className={cls} />;
  if (d.kind === "network") return <Network className={cls} />;
  return <HardDrive className={cls} />;
}

/** Pages for looking after the library, behind one Tools entry at the bottom of the sidebar. */
function LibraryTools() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const tools: [to: string, label: string, icon: React.ReactNode][] = [
    ["/duplicates", "Duplicates", <Copy className="size-3.5" />],
    ["/drives", "Drives", <HardDrive className="size-3.5" />],
    ["/stats", "Stats", <BarChart3 className="size-3.5" />],
    ["/settings#backup", "Backup", <DatabaseBackup className="size-3.5" />],
  ];
  const active = tools.some(([to]) => !to.includes("#") && pathname === to);
  return (
    <>
      <button
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.left + 8, y: r.top - 4 - tools.length * 34 });
        }}
        aria-haspopup="menu"
        className={clsx(
          "flex h-9 w-full items-center gap-3 rounded-lg px-2.5 text-sm",
          active ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200",
        )}
      >
        <Wrench className="size-4" />
        <span className="flex-1 text-left">Tools</span>
        <ChevronRight className="size-3.5 -rotate-90 text-subtle" />
      </button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={tools.map(([to, label, icon]) => ({ label, icon, onClick: () => navigate(to) }))}
        />
      )}
    </>
  );
}

/** Progress of the background folder scan, shown while one is running. */
function ScanIndicator() {
  const { data: scan } = useQuery({ queryKey: ["scan-status"], queryFn: api.scanStatus, staleTime: Infinity });
  if (!scan?.active) return null;
  return (
    <div className="mb-1 rounded-md bg-zinc-800/50 px-2.5 py-2 text-xs text-zinc-400" title={scan.currentFolder ?? scan.root ?? ""}>
      <div className="flex items-center gap-2 text-zinc-300">
        <Loader2 className="size-3.5 shrink-0 animate-spin text-violet-400" />
        <span className="truncate">Scanning {scan.root ? folderName(scan.root) : ""}</span>
      </div>
      <div className="mt-1 pl-5.5 tabular-nums">
        {scan.videosFound} videos · {scan.foldersScanned} folders
        {scan.newVideos > 0 && ` · ${scan.newVideos} new`}
        {scan.queued > 0 && ` · ${scan.queued} more queued`}
      </div>
    </div>
  );
}

/** Saved searches, listed under Pinned; right-click to rename or delete. */
function SmartLabelItems() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const loc = useLocation();
  const { data: smart = [] } = useQuery({ queryKey: ["smart-labels"], queryFn: api.listSmartLabels });
  const [menu, setMenu] = useState<{ x: number; y: number; label: SmartLabel } | null>(null);
  const [renaming, setRenaming] = useState<SmartLabel | null>(null);
  const [deleting, setDeleting] = useState<SmartLabel | null>(null);
  const activeId = loc.pathname === "/search" ? Number(new URLSearchParams(loc.search).get("smart")) : null;
  if (!smart.length) return null;

  return (
    <>
      {smart.map((s) => (
          <div
            key={s.id}
            onClick={(e) => {
              const url = smartLabelUrl(s);
              if (handleCtrlNewTab(e, url)) return;
              navigate(url);
            }}
            {...middleClickTab(smartLabelUrl(s))}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, label: s });
            }}
            title={s.query}
            className={clsx(
              "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm",
              activeId === s.id ? "bg-zinc-800 text-zinc-50" : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200",
            )}
          >
            <Sparkles className="size-4 shrink-0" style={{ color: s.color }} />
            <span className="flex-1 truncate">{s.name}</span>
            <span className="text-xs tabular-nums text-subtle">{s.count}</span>
          </div>
        ))}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Open", icon: <Sparkles className="size-3.5" />, onClick: () => navigate(smartLabelUrl(menu.label)) },
            {
              label: "Open in new tab",
              icon: <ExternalLink className="size-3.5" />,
              onClick: () => useTabs.getState().openTab(smartLabelUrl(menu.label), { afterActive: true }),
            },
            { label: "Rename…", icon: <Pencil className="size-3.5" />, onClick: () => setRenaming(menu.label) },
            { separator: true, label: "" },
            { label: "Delete…", icon: <Trash2 className="size-3.5" />, danger: true, onClick: () => setDeleting(menu.label) },
          ]}
        />
      )}
      {renaming && <SmartLabelDialog existing={renaming} onClose={() => setRenaming(null)} />}
      {deleting && (
        <ConfirmDialog
          title={`Delete "${deleting.name}"?`}
          message="Only the saved search goes; no videos or labels are touched."
          confirmLabel="Delete smart label"
          danger
          onConfirm={() => api.deleteSmartLabel(deleting.id).then(() => qc.invalidateQueries({ queryKey: ["smart-labels"] }), toastError)}
          onClose={() => setDeleting(null)}
        />
      )}
    </>
  );
}

export function Sidebar() {
  const visualOn = useVisualFeature();
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives, refetchInterval: 15_000 });
  const { data: favorites = [] } = useQuery({ queryKey: ["favorites"], queryFn: api.listFavorites });
  const { data: smart = [] } = useQuery({ queryKey: ["smart-labels"], queryFn: api.listSmartLabels });
  const { data: watchlist = [] } = useWatchlist();
  const navigate = useNavigate();
  const current = useCurrentFolder();
  const loc = useLocation();
  const { sidebarOpen: open, setSidebarOpen, sidebarPinned: pinned, setSidebarPinned } = useUi();
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; path: string } | null>(null);
  const [peopleFolder, setPeopleFolder] = useState<string | null>(null);
  const floating = !pinned;

  const activeTabId = useTabs((s) => s.activeId);

  // Picking a page, folder, or tab closes the floating sidebar, so you land on what you chose.
  useEffect(() => setSidebarOpen(false), [activeTabId, loc.pathname, loc.search, setSidebarOpen]);

  // Ctrl+B opens/closes it (when pinned: unpins it); Esc closes it.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        if (pinned) setSidebarPinned(false);
        else setSidebarOpen(!useUi.getState().sidebarOpen);
      } else if (e.key === "Escape" && floating && useUi.getState().sidebarOpen && !document.querySelector("[data-overlay]")) {
        setSidebarOpen(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pinned, floating, setSidebarOpen, setSidebarPinned]);

  const hidden = floating && !open;
  const iconBtn = "rounded-md p-1.5 text-subtle hover:bg-zinc-800 hover:text-zinc-200";

  return (
    <>
      {floating && (
        // Dims the page; clicking it closes the sidebar.
        <div
          onClick={() => setSidebarOpen(false)}
          className={clsx(
            "fixed inset-0 z-40 bg-black/35 transition-opacity duration-200",
            open ? "opacity-100" : "pointer-events-none opacity-0",
          )}
        />
      )}
      <aside
        className={clsx(
          "overflow-hidden",
          floating
            ? // Slides by `left`, not a transform: a transform would trap its menus and dialogs inside it.
              clsx(
                "surface-overlay fixed bottom-3 top-3 z-50 w-[272px] rounded-2xl border border-zinc-700/80 bg-zinc-900/95 transition-[left] duration-200 ease-out",
                open && "backdrop-blur-xl",
              )
            : "w-64 shrink-0 border-r border-zinc-800/80 bg-zinc-900/45",
        )}
        style={floating ? { left: open ? 12 : -300 } : undefined}
        aria-hidden={hidden}
        // Keep hidden links out of the Tab order (React 18 types lack `inert`).
        {...(hidden && { inert: "" })}
      >
        <div className="flex h-full w-full flex-col">
          {floating && (
            <div className="flex h-12 items-center gap-2.5 pl-4 pr-2">
              <BrandMark />
              <span className="flex-1 font-semibold tracking-tight text-zinc-50">Cinedex</span>
              <button
                onClick={() => setSidebarPinned(true)}
                className={iconBtn}
                title="Keep open beside the page"
              >
                <Pin className="size-4" />
              </button>
              <button onClick={() => setSidebarOpen(false)} className={iconBtn} title="Close (Esc)">
                <X className="size-4" />
              </button>
            </div>
          )}
          <nav className="flex-1 overflow-y-auto px-2 pb-4">
            <div className="flex items-center justify-between px-2.5 pb-1.5 pt-2.5">
              <span className="text-xs font-semibold uppercase tracking-wider text-subtle">Library</span>
              {pinned && (
                <button
                  onClick={() => setSidebarPinned(false)}
                  className="-mr-1 rounded-md p-1 text-subtle hover:bg-zinc-800 hover:text-zinc-200"
                  title="Unpin: float the sidebar over the page instead (Ctrl+B)"
                  aria-label="Unpin sidebar"
                >
                  <PinOff className="size-3.5" />
                </button>
              )}
            </div>
            <NavItem to="/" icon={<Home className="size-4" />} label="Home" />
            <NavItem
              to="/watchlist"
              icon={<ListChecks className="size-4" />}
              label="Watchlist"
              badge={watchlist.filter((i) => !i.done).length}
            />
            <NavItem to="/people" icon={<Users className="size-4" />} label="People" />
            <NavItem to="/labels" icon={<Tags className="size-4" />} label="Labels" />
            {visualOn && <NavItem to="/visual" icon={<ScanSearch className="size-4" />} label="Visual search" />}

            {/* Pinned folders and smart labels, together. */}
            {favorites.length + smart.length > 0 && (
              <Section id="pinned" title="Pinned" count={favorites.length + smart.length}>
                {favorites.map((f) => {
                  const letter = f.path.slice(0, 2).toUpperCase();
                  const drive = drives.find((d) => d.path.slice(0, 2).toUpperCase() === letter);
                  return (
                    <div
                      key={f.id}
                      onClick={(e) => {
                        const url = browseUrl(f.path);
                        if (handleCtrlNewTab(e, url)) return;
                        navigate(url);
                      }}
                      {...middleClickTab(browseUrl(f.path))}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setFolderMenu({ x: e.clientX, y: e.clientY, path: f.path });
                      }}
                      title={f.path}
                      className={clsx(
                        "flex h-9 cursor-pointer items-center gap-3 rounded-lg px-2.5 text-sm",
                        current?.toLowerCase() === f.path.toLowerCase()
                          ? "bg-zinc-800 text-zinc-50"
                          : "text-zinc-400 hover:bg-zinc-800/60 hover:text-zinc-200",
                      )}
                    >
                      <Star className="size-4 shrink-0 fill-amber-400/80 text-amber-400/80" />
                      <span className="min-w-0 flex-1 truncate">{f.label}</span>
                      {/* Which drive it's on; just the letter, dimmed, when that drive isn't connected. */}
                      <span
                        title={drive ? `${drive.label} (${letter})` : `${letter} (not connected)`}
                        className={clsx(
                          "max-w-[5.5rem] shrink-0 truncate rounded bg-zinc-800 px-1.5 py-px text-xs font-medium",
                          drive ? "text-zinc-400" : "text-subtle",
                        )}
                      >
                        {drive ? drive.label : letter}
                      </span>
                    </div>
                  );
                })}
                <SmartLabelItems />
              </Section>
            )}


          <Section
            id="drives"
            title="Drives"
            count={drives.length}
            action={
              <button
                onClick={() => collapseAll.forEach((close) => close())}
                title="Collapse all folders"
                aria-label="Collapse all folders"
                className="mr-1 rounded-md p-1 text-subtle hover:bg-zinc-800 hover:text-zinc-200"
              >
                <ChevronsDownUp className="size-4" />
              </button>
            }
          >
              {drives.map((d) => (
                <FolderNode
                  key={d.path}
                  name={`${d.label} (${d.path.slice(0, 2)})`}
                  path={d.path}
                  depth={0}
                  icon={driveIcon(d)}
                  below={<DriveSpaceBar drive={d} compact />}
                  onContextMenu={(e, path) => setFolderMenu({ x: e.clientX, y: e.clientY, path })}
                />
              ))}
          </Section>
          </nav>
          <div className="border-t border-zinc-800/80 p-2">
            <ScanIndicator />
            <LibraryTools />
            <NavItem to="/settings" icon={<Settings className="size-4" />} label="Settings" />
          </div>
        </div>
      </aside>
      {folderMenu && (
        <ContextMenu
          x={folderMenu.x}
          y={folderMenu.y}
          onClose={() => setFolderMenu(null)}
          items={[
            { label: "Open", icon: <FolderOpen className="size-3.5" />, onClick: () => navigate(browseUrl(folderMenu.path)) },
            {
              label: "Open in new tab",
              icon: <ExternalLink className="size-3.5" />,
              onClick: () => useTabs.getState().openTab(browseUrl(folderMenu.path), { afterActive: true }),
            },
            {
              label: "Tag with people…",
              icon: <Users className="size-3.5" />,
              onClick: () => setPeopleFolder(folderMenu.path),
            },
            {
              label: "Open in Explorer",
              icon: <Folder className="size-3.5" />,
              onClick: () => api.openInExplorer(folderMenu.path).catch(toastError),
            },
          ]}
        />
      )}
      {peopleFolder && (
        <TagPeopleFoldersDialog folders={[peopleFolder]} defaultRecursive onClose={() => setPeopleFolder(null)} />
      )}
    </>
  );
}
