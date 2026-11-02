import { ArrowLeft, ArrowRight, Command, FolderOpen, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Route, Routes, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { api } from "./api";
import { useBackendEvents } from "./api/events";
import { Sidebar } from "./components/Sidebar";
import { Toasts } from "./components/ui";
import { Shortcuts } from "./components/Shortcuts";
import { BulkBar } from "./components/VideoGrid";
import { Browse } from "./routes/Browse";
import { DrivesPage } from "./routes/Drives";
import { DuplicatesPage } from "./routes/Duplicates";
import { Home } from "./routes/Home";
import { LabelDetail } from "./routes/LabelDetail";
import { Labels } from "./routes/Labels";
import { SearchPage } from "./routes/Search";
import { SettingsPage } from "./routes/Settings";
import { StatsPage } from "./routes/Stats";
import { WatchlistPage } from "./routes/Watchlist";
import { toastError, useUi } from "./store";

function SearchBox() {
  const navigate = useNavigate();
  const loc = useLocation();
  const urlQuery = loc.pathname === "/search" ? new URLSearchParams(loc.search).get("q") ?? "" : "";
  const [value, setValue] = useState(urlQuery);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => setValue(urlQuery), [urlQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey && e.key === "f") || (e.key === "/" && (e.target as HTMLElement).tagName !== "INPUT")) {
        e.preventDefault();
        ref.current?.focus();
        ref.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <form
      className="relative w-full max-w-xl"
      onSubmit={(e) => {
        e.preventDefault();
        navigate(`/search?q=${encodeURIComponent(value.trim())}`);
      }}
    >
      <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search by name or tag:anime -tag:seen is:unwatched   (Ctrl+F)"
        className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pl-9 pr-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500"
      />
    </form>
  );
}

function SidebarToggle() {
  const { sidebarOpen, toggleSidebar } = useUi();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "b") {
        e.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar]);
  return (
    <button
      onClick={toggleSidebar}
      className="-ml-2 shrink-0 rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      title={`${sidebarOpen ? "Hide" : "Show"} sidebar (Ctrl+B)`}
    >
      {sidebarOpen ? <PanelLeftClose className="size-4" /> : <PanelLeftOpen className="size-4" />}
    </button>
  );
}

/** Back/forward through in-app navigation; also wired to the mouse's side buttons. */
function HistoryButtons() {
  const navigate = useNavigate();
  const loc = useLocation();
  // React Router stores this entry's position in the history stack as `idx`.
  const idx: number = window.history.state?.idx ?? 0;
  const canBack = idx > 0;
  const canForward = idx < window.history.length - 1;

  useEffect(() => {
    const onMouseUp = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      // Stop the webview's own back/forward so we don't move two steps.
      e.preventDefault();
      navigate(e.button === 3 ? -1 : 1);
    };
    window.addEventListener("mouseup", onMouseUp);
    return () => window.removeEventListener("mouseup", onMouseUp);
  }, [navigate]);

  const btn = "rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:pointer-events-none disabled:opacity-30";
  return (
    <div className="flex shrink-0 items-center gap-0.5" key={loc.key}>
      <button className={btn} disabled={!canBack} onClick={() => navigate(-1)} title="Back">
        <ArrowLeft className="size-4" />
      </button>
      <button className={btn} disabled={!canForward} onClick={() => navigate(1)} title="Forward">
        <ArrowRight className="size-4" />
      </button>
    </div>
  );
}

/** Opens the folder being browsed in Windows Explorer; only shown on folder screens. */
function OpenFolderButton() {
  const loc = useLocation();
  const folder = loc.pathname === "/browse" ? new URLSearchParams(loc.search).get("path") : null;
  if (!folder) return null;
  return (
    <button
      onClick={() => api.openInExplorer(folder).catch(toastError)}
      className="flex shrink-0 items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
      title={`Open ${folder} in File Explorer`}
    >
      <FolderOpen className="size-4" />
      Open in Explorer
    </button>
  );
}

/** How far down each history entry was scrolled, by React Router's location key. */
const scrollPositions = new Map<string, number>();

/**
 * Pages scroll inside <main>, which the webview doesn't restore by itself. Remember each
 * entry's position; going back or forward returns to it, opening something new starts
 * at the top.
 */
function useScrollRestoration(ref: RefObject<HTMLElement>) {
  const loc = useLocation();
  const navType = useNavigationType();
  const keyRef = useRef(loc.key);
  const restoring = useRef(false);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Clamped scrolls while a page is still filling in aren't the user's position.
    const onScroll = () => !restoring.current && scrollPositions.set(keyRef.current, el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, [ref]);

  // Layout effect: runs before the browser paints the new page or fires its scroll events.
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    keyRef.current = loc.key;
    const target = navType === "POP" ? (scrollPositions.get(loc.key) ?? 0) : 0;
    el.scrollTop = target;
    if (target === 0) return;

    // The page may still be loading or laying out, and a list virtualizer attaching can
    // scroll <main> back to the top. Keep putting the position back until it has held for a
    // few checks (up to a second), and stop as soon as the user scrolls themselves.
    restoring.current = true;
    let tries = 0;
    let held = 0;
    let timer = 0;
    const stop = () => {
      clearTimeout(timer);
      restoring.current = false;
      el.removeEventListener("wheel", stop);
      el.removeEventListener("mousedown", stop);
      window.removeEventListener("keydown", stop);
    };
    const tick = () => {
      if (Math.abs(el.scrollTop - target) < 1) held++;
      else {
        held = 0;
        el.scrollTop = target;
      }
      if (held >= 3 || ++tries > 60) {
        stop();
        scrollPositions.set(loc.key, el.scrollTop);
      } else timer = window.setTimeout(tick, 16);
    };
    el.addEventListener("wheel", stop, { passive: true });
    el.addEventListener("mousedown", stop);
    window.addEventListener("keydown", stop);
    timer = window.setTimeout(tick, 0);
    return stop;
  }, [ref, loc.key, navType]);
}

/** Top spacing for pages without a sticky toolbar. */
function Page({ children }: { children: ReactNode }) {
  return <div className="pt-5">{children}</div>;
}

export function App() {
  useBackendEvents();
  const loc = useLocation();
  const clearSelection = useUi((s) => s.clearSelection);
  const mainRef = useRef<HTMLElement>(null);
  useScrollRestoration(mainRef);

  useEffect(() => clearSelection(), [loc.pathname, loc.search, clearSelection]);

  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center gap-3 border-b border-zinc-800/80 px-6">
          <SidebarToggle />
          <HistoryButtons />
          <SearchBox />
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))}
              className="flex items-center gap-1.5 rounded-md px-2 py-1.5 text-sm text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
              title="Quick jump to a folder, label, video or page (Ctrl+K). Press ? for all shortcuts."
            >
              <Command className="size-4" />
              <kbd className="rounded border border-zinc-700 px-1 font-mono text-[10px] text-zinc-500">Ctrl K</kbd>
            </button>
            <OpenFolderButton />
            {import.meta.env.DEV && (
              <span
                className="rounded-md border border-amber-500/50 bg-amber-500/15 px-2 py-0.5 text-[11px] font-bold tracking-wider text-amber-300"
                title="Development build (npm run tauri dev). The installed app doesn't show this."
              >
                DEV
              </span>
            )}
          </div>
        </header>
        {/* No top padding here: sticky toolbars pin to the padding edge, so pages add their own. */}
        <main ref={mainRef} className="flex-1 overflow-y-auto px-6 pb-24 [overflow-anchor:none]" onClick={clearSelection}>
          <Routes>
            <Route path="/" element={<Page><Home /></Page>} />
            <Route path="/browse" element={<Browse />} />
            <Route path="/labels" element={<Page><Labels /></Page>} />
            <Route path="/labels/:id" element={<LabelDetail />} />
            <Route path="/stats" element={<Page><StatsPage /></Page>} />
            <Route path="/drives" element={<Page><DrivesPage /></Page>} />
            <Route path="/duplicates" element={<Page><DuplicatesPage /></Page>} />
            <Route path="/watchlist" element={<Page><WatchlistPage /></Page>} />
            <Route path="/search" element={<Page><SearchPage /></Page>} />
            <Route path="/settings" element={<Page><SettingsPage /></Page>} />
          </Routes>
        </main>
      </div>
      <BulkBar />
      <Shortcuts />
      <Toasts />
    </div>
  );
}
