import { useVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * Renders only the rows near the viewport. Scrolls with the page (the app's <main>), so
 * it can sit below other content; row heights are measured as they render.
 */
export function VirtualRows({
  count,
  estimateSize,
  gap = 0,
  overscan = 4,
  onWidth,
  renderRow,
}: {
  count: number;
  /** Best guess at a row's height before it's measured, in px. */
  estimateSize: number;
  gap?: number;
  overscan?: number;
  /** Called with the available width, e.g. to work out how many cards fit a row. */
  onWidth?: (width: number) => void;
  renderRow: (index: number) => ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Where the rows start inside the scroll container; content above can change height.
  const [margin, setMargin] = useState(0);
  const onWidthRef = useRef(onWidth);
  onWidthRef.current = onWidth;

  useLayoutEffect(() => {
    const el = ref.current;
    const sc = el?.closest("main");
    if (!el || !sc) return;
    const update = () => {
      setMargin(Math.round(el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop));
      onWidthRef.current?.(el.clientWidth);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    if (sc.firstElementChild) ro.observe(sc.firstElementChild);
    return () => ro.disconnect();
  }, []);

  const v = useVirtualizer({
    count,
    // Read straight from the DOM so the virtualizer attaches in its first layout pass. Attached
    // later, it would scroll <main> to its own start offset and undo a restored position.
    getScrollElement: () => ref.current?.closest("main") ?? null,
    estimateSize: () => estimateSize,
    gap,
    overscan,
    scrollMargin: margin,
  });

  // A new column count or card width changes every row's height (nothing to redo on mount).
  const lastEstimate = useRef(estimateSize);
  useLayoutEffect(() => {
    if (lastEstimate.current === estimateSize) return;
    lastEstimate.current = estimateSize;
    v.measure();
  }, [v, estimateSize]);

  return (
    <div ref={ref} className="relative w-full" style={{ height: v.getTotalSize() }}>
      {v.getVirtualItems().map((row) => (
        <div
          key={row.key}
          data-index={row.index}
          ref={v.measureElement}
          className="absolute left-0 top-0 w-full"
          style={{ transform: `translateY(${row.start - margin}px)` }}
        >
          {renderRow(row.index)}
        </div>
      ))}
    </div>
  );
}
