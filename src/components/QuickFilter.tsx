import clsx from "clsx";
import { Filter, X } from "lucide-react";
import { useEffect, useRef } from "react";

/** Keys that already mean something on their own: "/" search, "?" shortcuts, space. */
const NOT_A_START = new Set(["/", "?", " "]);

const typingIn = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));

/** Every word of the filter appears in the name, in any order, ignoring case. */
export function matchesFilter(name: string, filter: string) {
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const lower = name.toLowerCase();
  return words.every((w) => lower.includes(w));
}

/**
 * A filter box that starts as soon as you type anywhere on the page (not in another
 * field or dialog). Esc clears it, ↓ moves into the results, Enter opens the first one.
 */
export function QuickFilter({
  value,
  onChange,
  onEnter,
  placeholder = "Filter",
  wide = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onEnter?: () => void;
  placeholder?: string;
  wide?: boolean;
}) {
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.key.length !== 1 || NOT_A_START.has(e.key) || typingIn(e.target) || document.querySelector("[data-overlay]")) return;
      e.preventDefault();
      onChange(value + e.key);
      ref.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [value, onChange]);

  const clear = () => {
    onChange("");
    ref.current?.blur();
  };

  return (
    <div className="relative">
      <Filter className={clsx("pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2", value ? "text-violet-400" : "text-subtle")} />
      <input
        ref={ref}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            clear();
          } else if (e.key === "Enter") {
            e.preventDefault();
            onEnter?.();
          } else if (e.key === "ArrowDown") {
            // Hand over to the arrow-key navigation, starting at the first result.
            e.preventDefault();
            const first = document.querySelector<HTMLElement>("main [data-nav]");
            if (first) {
              ref.current?.blur();
              first.focus();
              if (first.dataset.nav === "video") first.click();
            }
          }
        }}
        placeholder={placeholder}
        title="Just start typing to filter this folder"
        spellCheck={false}
        className={clsx(
          // Compact until it's in use, so the toolbar keeps its room.
          "rounded-md border bg-zinc-900 py-1.5 pl-8 pr-7 text-sm text-zinc-100 outline-none transition-[width] duration-150 placeholder:text-subtle",
          wide
            ? value
              ? "w-72 border-violet-500/70"
              : "w-56 border-zinc-800 focus:w-72 focus:border-violet-500"
            : value
              ? "w-52 border-violet-500/70"
              : "w-28 border-zinc-800 focus:w-52 focus:border-violet-500",
        )}
      />
      {value && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            clear();
          }}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-subtle hover:bg-zinc-800 hover:text-zinc-200"
          title="Clear filter (Esc)"
        >
          <X className="size-3.5" />
        </button>
      )}
    </div>
  );
}
