import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { QuickJump } from "./QuickJump";
import { browseUrl, parentFolder } from "./Sidebar";
import { Modal } from "./ui";
import { useTabs } from "../tabs";

const SHORTCUT_GROUPS: { title: string; items: [keys: string[], what: string][] }[] = [
  {
    title: "Navigation",
    items: [
      [["Ctrl", "K"], "Quick jump to a folder, label, video or page"],
      [["Ctrl", "F", "/", "/"], "Focus the search bar"],
      [["Just type"], "Filter the current folder (Esc clears, Enter opens first match)"],
      [["↑", "↓", "←", "→"], "Move between videos and folders"],
      [["Enter"], "Play highlighted video / open highlighted folder"],
      [["Backspace"], "Up one folder"],
      [["Alt", "←", "/", "Alt", "→"], "Back / forward"],
    ],
  },
  {
    title: "Selection & editing",
    items: [
      [["Ctrl", "A"], "Select all videos"],
      [["F2"], "Rename the selected video"],
      [["Delete"], "Delete selected videos"],
      [["Esc"], "Clear selection or close panels"],
    ],
  },
  {
    title: "Tabs",
    items: [
      [["Ctrl", "T"], "Open a new tab"],
      [["Ctrl", "W"], "Close the current tab"],
      [["Ctrl", "Shift", "T"], "Reopen the last closed tab"],
      [["Ctrl", "Tab"], "Next tab (Ctrl+Shift+Tab for previous)"],
      [["Ctrl", "1–9"], "Jump to a tab by position (9 for last)"],
    ],
  },
  {
    title: "General",
    items: [
      [["Ctrl", "B"], "Open / close sidebar (unpins if pinned)"],
      [["?"], "Show keyboard shortcuts"],
    ],
  },
];

function KeyCaps({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {keys.map((k, i) =>
        k === "/" && i > 0 && i < keys.length - 1 ? (
          <span key={i} className="px-0.5 text-xs text-subtle">
            or
          </span>
        ) : (
          <kbd
            key={i}
            className="rounded-md border border-zinc-700/90 bg-zinc-800/90 px-1.5 py-0.5 font-mono text-[11px] font-medium text-zinc-200 shadow-xs"
          >
            {k}
          </kbd>
        ),
      )}
    </span>
  );
}

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

/** Cards and tiles the arrow keys move between, in on-screen order. */
const navTargets = () =>
  [...document.querySelectorAll<HTMLElement>("main [data-nav]")].filter((el) => el.offsetParent !== null);

/** The element the arrow keys move from: the focused one, else the selected video. */
function currentTarget(targets: HTMLElement[]): HTMLElement | null {
  const focused = document.activeElement as HTMLElement | null;
  if (focused && targets.includes(focused)) return focused;
  return targets.find((el) => el.dataset.selected === "true") ?? null;
}

/** Next target in a direction: left/right by order, up/down by the nearest row then column. */
function step(targets: HTMLElement[], from: HTMLElement, key: string): HTMLElement | null {
  const i = targets.indexOf(from);
  if (key === "ArrowLeft") return targets[i - 1] ?? null;
  if (key === "ArrowRight") return targets[i + 1] ?? null;
  const r = from.getBoundingClientRect();
  const cx = r.left + r.width / 2;
  const down = key === "ArrowDown";
  const candidates = targets
    .map((el) => ({ el, rect: el.getBoundingClientRect() }))
    .filter(({ rect }) => (down ? rect.top >= r.bottom - 4 : rect.bottom <= r.top + 4));
  if (!candidates.length) return null;
  const rowY = down ? Math.min(...candidates.map((c) => c.rect.top)) : Math.max(...candidates.map((c) => c.rect.bottom));
  const row = candidates.filter((c) => Math.abs((down ? c.rect.top : c.rect.bottom) - rowY) < 8);
  row.sort((a, b) => Math.abs(a.rect.left + a.rect.width / 2 - cx) - Math.abs(b.rect.left + b.rect.width / 2 - cx));
  return row[0]?.el ?? null;
}

function moveTo(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: "nearest" });
  // Videos become the selection, so F2 / Delete / the bulk bar act on what's highlighted.
  if (el.dataset.nav === "video") el.click();
}

/** App-wide keyboard shortcuts, the Ctrl+K quick jump and the "?" cheat sheet. */
export function Shortcuts() {
  const navigate = useNavigate();
  const loc = useLocation();
  const [jump, setJump] = useState(false);
  const [help, setHelp] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setJump((j) => !j);
        return;
      }
      if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "t") {
        e.preventDefault();
        if (e.shiftKey) useTabs.getState().reopenClosedTab();
        else useTabs.getState().openTab("/");
        return;
      }
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        const { tabs, activeId, closeTab } = useTabs.getState();
        const active = tabs.find((t) => t.id === activeId);
        if (active && (!active.pinned || tabs.length === 1)) closeTab(activeId);
        return;
      }
      if (e.ctrlKey && !e.altKey && e.key === "Tab") {
        e.preventDefault();
        useTabs.getState().cycleTab(e.shiftKey ? -1 : 1);
        return;
      }
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key >= "1" && e.key <= "9") {
        e.preventDefault();
        useTabs.getState().activateByNumber(Number(e.key));
        return;
      }
      if (e.altKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault(); // instead of the webview's own history step, so it's one step
        navigate(e.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (typing(e.target) || document.querySelector("[data-overlay]") || e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === "?") {
        e.preventDefault();
        setHelp(true);
      } else if (e.key === "Backspace" && loc.pathname === "/browse") {
        const path = new URLSearchParams(loc.search).get("path");
        const parent = path ? parentFolder(path.replace(/\\$/, "")) : null;
        if (path && parent && parent.toLowerCase() !== path.toLowerCase()) {
          e.preventDefault();
          navigate(browseUrl(parent));
        }
      } else if (e.key.startsWith("Arrow")) {
        const targets = navTargets();
        if (!targets.length) return;
        e.preventDefault();
        const from = currentTarget(targets);
        const next = from ? step(targets, from, e.key) : targets[0];
        if (next) moveTo(next);
      } else if (e.key === "Enter") {
        const el = document.activeElement as HTMLElement | null;
        if (!el?.dataset.nav) return;
        e.preventDefault();
        // Videos and folders open on double-click; watchlist items on a plain click.
        if (el.dataset.nav === "item") el.click();
        else el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigate, loc.pathname, loc.search]);

  return (
    <>
      {jump && <QuickJump onClose={() => setJump(false)} />}
      {help && (
        <Modal title="Keyboard shortcuts" width="max-w-lg" onClose={() => setHelp(false)}>
          <div className="space-y-4">
            {SHORTCUT_GROUPS.map((group) => (
              <div key={group.title}>
                <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-subtle">{group.title}</div>
                <div className="divide-y divide-zinc-800/70 rounded-xl border border-zinc-800/80 bg-zinc-950/40 px-3">
                  {group.items.map(([keys, what]) => (
                    <div key={what} className="flex items-center justify-between gap-4 py-2 text-sm">
                      <span className="text-zinc-300">{what}</span>
                      <KeyCaps keys={keys} />
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
