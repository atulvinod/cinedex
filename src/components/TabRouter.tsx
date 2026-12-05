import { useEffect, useMemo, type ReactNode } from "react";
import { Router, parsePath, type Location, type Navigator, type To } from "react-router-dom";
import { currentEntryOf, normalizeUrl, useActiveTab, useTabs } from "../tabs";

/** Extract an internal route from a React Router `<Link>` anchor (`href="#/..."`). */
function internalLinkUrl(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const anchor = target.closest("a[href]");
  if (!anchor) return null;
  const href = anchor.getAttribute("href");
  if (!href || !href.startsWith("#/")) return null;
  return href.slice(1);
}

/**
 * Bridges Cinedex's multi-tab store to `react-router-dom`.
 * Every `<Link>`, `<NavLink>`, `useNavigate()`, `useLocation()`, and `useNavigationType()`
 * operates against the active tab's own history stack, and middle-clicking or Ctrl+clicking
 * any internal `<Link>` opens it in a background tab.
 */
export function TabRouter({ children }: { children: ReactNode }) {
  const activeTab = useActiveTab();
  const navigationType = useTabs((s) => s.navigationType);
  const entry = currentEntryOf(activeTab);

  const location = useMemo<Location>(() => {
    const parsed = parsePath(entry.url);
    return {
      pathname: parsed.pathname || "/",
      search: parsed.search || "",
      hash: parsed.hash || "",
      state: null,
      key: entry.key,
    };
  }, [entry.url, entry.key]);

  const navigator = useMemo<Navigator>(
    () => ({
      createHref: (to: To) => `#${normalizeUrl(to)}`,
      push: (to: To) => useTabs.getState().navigate(to),
      replace: (to: To) => useTabs.getState().navigate(to, { replace: true }),
      go: (delta: number) => useTabs.getState().go(delta),
    }),
    [],
  );

  // Middle-click and Ctrl/Cmd+Click on any internal `<Link>` open in a background tab.
  useEffect(() => {
    const onMouseDown = (e: MouseEvent) => {
      if (e.button === 1 && internalLinkUrl(e.target)) {
        e.preventDefault();
      }
    };
    const onAuxClick = (e: MouseEvent) => {
      if (e.button !== 1) return;
      const url = internalLinkUrl(e.target);
      if (!url) return;
      e.preventDefault();
      e.stopPropagation();
      useTabs.getState().openTab(url, { background: true, afterActive: true });
    };
    const onClick = (e: MouseEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      const url = internalLinkUrl(e.target);
      if (!url) return;
      e.preventDefault();
      e.stopPropagation();
      useTabs.getState().openTab(url, { background: true, afterActive: true });
    };
    document.addEventListener("mousedown", onMouseDown, true);
    document.addEventListener("auxclick", onAuxClick, true);
    document.addEventListener("click", onClick, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown, true);
      document.removeEventListener("auxclick", onAuxClick, true);
      document.removeEventListener("click", onClick, true);
    };
  }, []);

  return (
    <Router location={location} navigationType={navigationType} navigator={navigator}>
      {children}
    </Router>
  );
}
