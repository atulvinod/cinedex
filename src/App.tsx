import { ArrowLeft, ArrowRight, Command, Home as HomeIcon, ListChecks, Search, Users, X } from "lucide-react";
import { Suspense, lazy, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { Route, Routes, useLocation, useNavigate, useNavigationType } from "react-router-dom";
import { useBackendEvents } from "./api/events";
import { DetailPanel } from "./components/DetailPanel";
import { PersonAvatar } from "./components/PersonPicker";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
import { Toasts } from "./components/ui";
import { Shortcuts } from "./components/Shortcuts";
import { BulkBar } from "./components/VideoGrid";
import { Home } from "./routes/Home";
import { useUi } from "./store";

const Browse = lazy(() => import("./routes/Browse").then((m) => ({ default: m.Browse })));
const DrivesPage = lazy(() => import("./routes/Drives").then((m) => ({ default: m.DrivesPage })));
const DuplicatesPage = lazy(() => import("./routes/Duplicates").then((m) => ({ default: m.DuplicatesPage })));
const LabelDetail = lazy(() => import("./routes/LabelDetail").then((m) => ({ default: m.LabelDetail })));
const Labels = lazy(() => import("./routes/Labels").then((m) => ({ default: m.Labels })));
const SearchPage = lazy(() => import("./routes/Search").then((m) => ({ default: m.SearchPage })));
const VisualPage = lazy(() => import("./routes/Visual").then((m) => ({ default: m.VisualPage })));
const PeoplePage = lazy(() => import("./routes/People").then((m) => ({ default: m.PeoplePage })));
const PersonPage = lazy(() => import("./routes/Person").then((m) => ({ default: m.PersonPage })));
const SettingsPage = lazy(() => import("./routes/Settings").then((m) => ({ default: m.SettingsPage })));
const StatsPage = lazy(() => import("./routes/Stats").then((m) => ({ default: m.StatsPage })));
const WatchlistPage = lazy(() => import("./routes/Watchlist").then((m) => ({ default: m.WatchlistPage })));
import { handleCtrlNewTab, middleClickTab, useActiveTab, useTabs } from "./tabs";
import { useWatchlist } from "./lib/watchlist";
import { personName, plainSearchWords, usePeopleMatching } from "./lib/faces";
import clsx from "clsx";

function SearchBox() {
  const navigate = useNavigate();
  const loc = useLocation();
  const urlQuery = loc.pathname === "/search" ? new URLSearchParams(loc.search).get("q") ?? "" : "";
  const [value, setValue] = useState(urlQuery);
  const [open, setOpen] = useState(false);
  // -1 is "search videos"; 0.. picks a person.
  const [active, setActive] = useState(-1);
  const ref = useRef<HTMLInputElement>(null);
  const people = usePeopleMatching(plainSearchWords(value), 5);

  useEffect(() => setValue(urlQuery), [urlQuery]);
  useEffect(() => setActive(-1), [value]);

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

  const showList = open && people.length > 0;
  const go = (to: string) => {
    setOpen(false);
    ref.current?.blur();
    navigate(to);
  };

  return (
    <form
      className="relative w-full max-w-xl"
      onSubmit={(e) => {
        e.preventDefault();
        if (showList && active >= 0) go(`/people/${people[active].id}`);
        else go(`/search?q=${encodeURIComponent(value.trim())}`);
      }}
    >
      <div className="group/search relative flex items-center rounded-xl border border-zinc-800/90 bg-zinc-900/80 shadow-[inset_0_1px_2px_rgba(0,0,0,0.3)] transition-all duration-150 hover:border-zinc-700/90 focus-within:border-violet-500/70 focus-within:bg-zinc-900 focus-within:ring-2 focus-within:ring-violet-500/20">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-subtle transition-colors group-focus-within/search:text-violet-400" />
        <input
          ref={ref}
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(e) => {
            if (!showList) return;
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => (a + 1 >= people.length ? -1 : a + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => (a <= -1 ? people.length - 1 : a - 1));
            } else if (e.key === "Escape") {
              setOpen(false);
            }
          }}
          role="combobox"
          aria-expanded={showList}
          aria-controls="search-suggestions"
          aria-activedescendant={showList && active >= 0 ? `search-person-${people[active].id}` : undefined}
          placeholder="Search videos, people, or tag:anime -tag:seen is:unwatched"
          className="w-full bg-transparent py-2 pl-9 pr-16 text-sm text-zinc-100 outline-none placeholder:text-subtle"
        />
        {value ? (
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setValue("");
              ref.current?.focus();
            }}
            aria-label="Clear search"
            className="absolute right-2 rounded-md p-1 text-subtle transition-colors hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="size-3.5" />
          </button>
        ) : (
          <kbd className="pointer-events-none absolute right-2.5 rounded-md border border-zinc-700/70 bg-zinc-800/70 px-1.5 py-0.5 font-mono text-[11px] text-subtle">
            Ctrl F
          </kbd>
        )}
      </div>
      {showList && (
        <div
          id="search-suggestions"
          role="listbox"
          // Keep focus in the box while clicking a row.
          onMouseDown={(e) => e.preventDefault()}
          className="animate-overlay-in surface-overlay absolute inset-x-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-zinc-700/80 bg-zinc-900/95 p-1 backdrop-blur-xl"
        >
          <button
            type="submit"
            role="option"
            aria-selected={active === -1}
            onMouseEnter={() => setActive(-1)}
            className={clsx(
              "flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors",
              active === -1 ? "bg-violet-600/20 text-zinc-50" : "text-zinc-300",
            )}
          >
            <Search className="size-4 shrink-0 text-violet-400" />
            <span className="truncate">
              Search videos for “<span className="text-zinc-100">{value.trim()}</span>”
            </span>
            <span className="ml-auto shrink-0 text-xs text-subtle">Enter</span>
          </button>
          <div className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-subtle">People</div>
          {people.map((p, i) => (
            <button
              key={p.id}
              id={`search-person-${p.id}`}
              type="button"
              role="option"
              aria-selected={active === i}
              onMouseEnter={() => setActive(i)}
              onClick={() => go(`/people/${p.id}`)}
              className={clsx(
                "flex w-full items-center gap-3 rounded-lg px-3 py-1.5 text-left text-sm transition-colors",
                active === i ? "bg-violet-600/20 text-zinc-50" : "text-zinc-300",
              )}
            >
              <PersonAvatar face={p.cover} name={p.name} className="size-8 shrink-0 text-xs" />
              <span className="truncate">{personName(p)}</span>
              <span className="ml-auto shrink-0 text-xs text-subtle">
                {p.videos} video{p.videos === 1 ? "" : "s"}
              </span>
            </button>
          ))}
        </div>
      )}
    </form>
  );
}

/** One-click Home, Watchlist and People, next to back/forward; middle-click or Ctrl+Click opens in a background tab. */
function QuickLinks() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { data: watchlist = [] } = useWatchlist();
  const left = watchlist.filter((i) => !i.done).length;
  const link = (active: boolean) =>
    clsx(
      "relative rounded-lg p-1.5 transition-colors",
      active
        ? "bg-zinc-800/90 text-violet-300 ring-1 ring-inset ring-zinc-700/70"
        : "text-zinc-400 hover:bg-zinc-800/70 hover:text-zinc-100",
    );
  const go = (url: string) => (e: React.MouseEvent) => {
    if (handleCtrlNewTab(e, url)) return;
    navigate(url);
  };
  return (
    <div className="flex shrink-0 items-center gap-0.5 border-l border-zinc-800 pl-2">
      <button
        className={link(pathname === "/")}
        onClick={go("/")}
        {...middleClickTab("/")}
        title="Home"
        aria-label="Home"
      >
        <HomeIcon className="size-4" />
      </button>
      <button
        className={link(pathname === "/watchlist")}
        onClick={go("/watchlist")}
        {...middleClickTab("/watchlist")}
        title={left ? `Watchlist · ${left} to watch` : "Watchlist"}
        aria-label="Watchlist"
      >
        <ListChecks className="size-4" />
        {left > 0 && (
          <span className="absolute -right-1 -top-1 min-w-4 rounded-full bg-violet-600 px-1 text-center text-xs font-semibold leading-4 text-white">
            {left > 99 ? "99+" : left}
          </span>
        )}
      </button>
      <button
        className={link(pathname.startsWith("/people"))}
        onClick={go("/people")}
        {...middleClickTab("/people")}
        title="People"
        aria-label="People"
      >
        <Users className="size-4" />
      </button>
    </div>
  );
}

/** Back/forward through the active tab's history; also wired to the mouse's side buttons. */
function HistoryButtons() {
  const navigate = useNavigate();
  const tab = useActiveTab();
  const canBack = tab.index > 0;
  const canForward = tab.index < tab.entries.length - 1;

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
    <div className="flex shrink-0 items-center gap-0.5">
      <button className={btn} disabled={!canBack} onClick={() => navigate(-1)} title="Back (Alt+←)">
        <ArrowLeft className="size-4" />
      </button>
      <button className={btn} disabled={!canForward} onClick={() => navigate(1)} title="Forward (Alt+→)">
        <ArrowRight className="size-4" />
      </button>
    </div>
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
    // few checks (up to ~2.4 seconds), and stop as soon as the user scrolls themselves.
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
      if (held >= 3) {
        stop();
        scrollPositions.set(loc.key, el.scrollTop);
      } else if (++tries > 150) {
        stop();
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
  const activeTabId = useTabs((s) => s.activeId);
  const clearSelection = useUi((s) => s.clearSelection);
  const mainRef = useRef<HTMLElement>(null);
  useScrollRestoration(mainRef);

  useEffect(() => clearSelection(), [activeTabId, loc.pathname, loc.search, clearSelection]);

  return (
    <div className="flex h-full flex-col">
      <TabBar />
      <header className="flex h-12 shrink-0 items-center gap-3 border-b border-zinc-800/80 bg-zinc-900 pl-4 pr-4">
        <HistoryButtons />
        <QuickLinks />
        <SearchBox />
        <div className="flex-1" />
        <button
          onClick={() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true }))}
          className="flex shrink-0 items-center gap-1.5 rounded-lg border border-transparent px-2.5 py-1.5 text-sm text-zinc-400 transition-colors hover:border-zinc-800 hover:bg-zinc-800/70 hover:text-zinc-100"
          title="Quick jump to a folder, label, video or page (Ctrl+K). Press ? for all shortcuts."
        >
          <Command className="size-3.5" />
          <kbd className="rounded-md border border-zinc-700/80 bg-zinc-950/70 px-1.5 py-0.5 font-mono text-[11px] text-subtle">Ctrl K</kbd>
        </button>
      </header>
      {/* Workspace row: pinned sidebar beside <main>, plus floating DetailPanel. */}
      <div className="flex min-h-0 flex-1">
        <Sidebar />
        {/* No top padding here: sticky toolbars pin to the padding edge, so pages add their own. */}
        <main
          ref={mainRef}
          className="relative isolate min-w-0 flex-1 overflow-y-auto bg-zinc-950 px-6 pb-24 [overflow-anchor:none]"
          onClick={clearSelection}
        >
          <div aria-hidden="true" className="ambient-canvas pointer-events-none absolute inset-x-0 top-0 -z-10 h-[340px]" />
          <Suspense fallback={<div className="pt-8" aria-busy="true" />}>
            <Routes key={activeTabId}>
              <Route path="/" element={<Page><Home /></Page>} />
              <Route path="/browse" element={<Browse />} />
              <Route path="/labels" element={<Page><Labels /></Page>} />
              <Route path="/labels/:id" element={<LabelDetail />} />
              <Route path="/stats" element={<Page><StatsPage /></Page>} />
              <Route path="/drives" element={<Page><DrivesPage /></Page>} />
              <Route path="/duplicates" element={<Page><DuplicatesPage /></Page>} />
              <Route path="/watchlist" element={<WatchlistPage />} />
              <Route path="/search" element={<Page><SearchPage /></Page>} />
              <Route path="/visual" element={<VisualPage />} />
              <Route path="/people" element={<PeoplePage />} />
              <Route path="/people/:id" element={<PersonPage />} />
              <Route path="/settings" element={<Page><SettingsPage /></Page>} />
            </Routes>
          </Suspense>
        </main>
        <DetailPanel />
      </div>
      <BulkBar />
      <Shortcuts />
      <Toasts />
    </div>
  );
}
