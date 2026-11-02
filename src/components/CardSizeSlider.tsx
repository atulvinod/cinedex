import { useLocation } from "react-router-dom";
import { CARD_SIZE, useUi } from "../store";
import { cardSizeScope } from "./VideoGrid";

/** Small-to-large card slider for the grid on this page; each page remembers its own size. */
export function CardSizeSlider() {
  const scope = cardSizeScope(useLocation().pathname);
  const value = useUi((s) => s.cardSizes[scope]) ?? CARD_SIZE.default;
  const setCardSize = useUi((s) => s.setCardSize);
  return (
    <label className="flex items-center gap-1.5 px-1 text-zinc-500" title="Card size">
      <svg className="size-3" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="3" y="3" width="8" height="8" rx="1" />
        <rect x="13" y="3" width="8" height="8" rx="1" />
        <rect x="3" y="13" width="8" height="8" rx="1" />
        <rect x="13" y="13" width="8" height="8" rx="1" />
      </svg>
      <input
        type="range"
        aria-label="Card size"
        min={CARD_SIZE.min}
        max={CARD_SIZE.max}
        step={8}
        value={value}
        onChange={(e) => setCardSize(scope, Number(e.target.value))}
        onDoubleClick={() => setCardSize(scope, CARD_SIZE.default)}
        className="w-20 accent-zinc-300"
      />
      <svg className="size-3.5" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="2" />
      </svg>
    </label>
  );
}
