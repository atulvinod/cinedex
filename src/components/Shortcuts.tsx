import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { QuickJump } from "./QuickJump";
import { browseUrl, parentFolder } from "./Sidebar";
import { Modal } from "./ui";

const SHORTCUTS: [keys: string, what: string][] = [
  ["Ctrl+K", "Quick jump to a folder, label, video or page"],
  ["Ctrl+F  or  /", "Search"],
  ["Just type", "Filter the folder you're in (Esc clears, Enter opens the first match)"],
  ["Arrow keys", "Move between videos and folders"],
  ["Enter", "Play the highlighted video / open the highlighted folder"],
  ["Backspace", "Up one folder"],
  ["Alt+←  /  Alt+→", "Back / forward"],
  ["Ctrl+A", "Select all videos"],
  ["F2", "Rename the selected video"],
  ["Delete", "Delete the selected videos"],
  ["Esc", "Clear the selection"],
  ["Ctrl+B", "Open / close the sidebar (unpins it if pinned)"],
  ["?", "This list"],
];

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
        <Modal title="Keyboard shortcuts" onClose={() => setHelp(false)}>
          <table className="w-full text-sm">
            <tbody>
              {SHORTCUTS.map(([keys, what]) => (
                <tr key={keys} className="border-b border-zinc-800/70 last:border-0">
                  <td className="whitespace-pre py-1.5 pr-4 align-top">
                    <kbd className="rounded border border-zinc-700 bg-zinc-800 px-1.5 py-0.5 font-mono text-[11px] text-zinc-200">{keys}</kbd>
                  </td>
                  <td className="py-1.5 text-zinc-400">{what}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Modal>
      )}
    </>
  );
}
