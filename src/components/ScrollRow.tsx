import clsx from "clsx";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/**
 * A sideways-scrolling row without a scrollbar: edge fade masks + round frosted chevrons at either
 * end page through it, shown while the pointer is over the row and there's more that way. Trackpad
 * and Shift+wheel scrolling still work.
 */
export function ScrollRow({ children, className }: { children: ReactNode; className?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const [edges, setEdges] = useState({ left: false, right: false });

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // A pixel of slack: scroll positions can be fractional at some zoom levels.
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  const scheduleUpdate = useCallback(() => {
    if (rafRef.current != null) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = null;
      update();
    });
  }, [update]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    const ro = new ResizeObserver(scheduleUpdate);
    ro.observe(el);
    // Cards arriving or leaving change the scroll width without resizing the row.
    const mo = new MutationObserver(scheduleUpdate);
    mo.observe(el, { childList: true });
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current);
      ro.disconnect();
      mo.disconnect();
    };
  }, [update, scheduleUpdate]);

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  const chevron = (dir: 1 | -1, shown: boolean) => (
    <button
      onClick={(e) => {
        e.stopPropagation();
        page(dir);
      }}
      aria-label={dir < 0 ? "Scroll left" : "Scroll right"}
      tabIndex={shown ? 0 : -1}
      className={clsx(
        // Centred on the thumbnails (cards are 16rem wide, so thumbnails are 9rem tall).
        "surface-overlay absolute top-[4.5rem] z-20 flex size-9 -translate-y-1/2 items-center justify-center rounded-full border border-zinc-700/80 bg-zinc-900/95 text-zinc-200 transition-[opacity,transform,background-color,border-color,color] duration-200 hover:scale-105 hover:border-zinc-500 hover:bg-zinc-800 hover:text-white",
        dir < 0 ? "-left-3" : "-right-3",
        shown
          ? "opacity-0 group-hover/row:opacity-100 group-focus-visible/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 focus-visible:opacity-100"
          : "pointer-events-none opacity-0",
      )}
    >
      {dir < 0 ? <ChevronLeft className="size-5" /> : <ChevronRight className="size-5" />}
    </button>
  );

  return (
    <div className="group/row relative">
      <div ref={ref} onScroll={scheduleUpdate} className={clsx("no-scrollbar overflow-x-auto", className)}>
        {children}
      </div>
      {/* Subtle left/right gradient masks so cards fade smoothly instead of hard-clipping. */}
      <div
        aria-hidden="true"
        className={clsx(
          "pointer-events-none absolute inset-y-0 -left-1 z-10 w-10 bg-gradient-to-r from-zinc-950 via-zinc-950/65 to-transparent transition-opacity duration-200",
          edges.left ? "opacity-100" : "opacity-0",
        )}
      />
      <div
        aria-hidden="true"
        className={clsx(
          "pointer-events-none absolute inset-y-0 -right-1 z-10 w-10 bg-gradient-to-l from-zinc-950 via-zinc-950/65 to-transparent transition-opacity duration-200",
          edges.right ? "opacity-100" : "opacity-0",
        )}
      />
      {chevron(-1, edges.left)}
      {chevron(1, edges.right)}
    </div>
  );
}
