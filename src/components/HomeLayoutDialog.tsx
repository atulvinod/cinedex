import clsx from "clsx";
import { ArrowDown, ArrowUp, Eye, EyeOff, GripVertical } from "lucide-react";
import { useState } from "react";
import { HOME_SECTIONS, type HomeLayout, type HomeSectionId } from "../lib/homeSections";
import { Button, Modal } from "./ui";

const info = new Map(HOME_SECTIONS.map((s) => [s.id, s]));

/** Reorder Home's sections (drag, or the arrows) and show or hide each one. */
export function HomeLayoutDialog({
  layout,
  onChange,
  onReset,
  onClose,
}: {
  layout: HomeLayout;
  onChange: (next: HomeLayout) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const [dragging, setDragging] = useState<HomeSectionId | null>(null);
  const move = (id: HomeSectionId, to: number) => {
    const order = layout.order.filter((x) => x !== id);
    order.splice(Math.max(0, Math.min(to, order.length)), 0, id);
    onChange({ ...layout, order });
  };
  const toggle = (id: HomeSectionId) =>
    onChange({ ...layout, hidden: layout.hidden.includes(id) ? layout.hidden.filter((x) => x !== id) : [...layout.hidden, id] });

  return (
    <Modal title="Customize Home" onClose={onClose}>
      <p className="mb-3 text-[13px] text-zinc-400">Drag sections into the order you like, and hide the ones you don't use.</p>
      <ul className="space-y-1.5">
        {layout.order.map((id, i) => {
          const s = info.get(id)!;
          const hidden = layout.hidden.includes(id);
          return (
            <li
              key={id}
              draggable
              onDragStart={(e) => {
                setDragging(id);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(e) => {
                e.preventDefault();
                if (dragging && dragging !== id) move(dragging, i);
              }}
              className={clsx(
                "flex items-center gap-2.5 rounded-lg border px-2 py-2",
                dragging === id ? "border-violet-500 bg-violet-950/30" : "border-zinc-800 bg-zinc-950/60",
              )}
            >
              <GripVertical className="size-4 shrink-0 cursor-grab text-zinc-500" />
              <div className={clsx("min-w-0 flex-1", hidden && "opacity-50")}>
                <div className="truncate text-sm text-zinc-100">{s.label}</div>
                <div className="truncate text-xs text-zinc-500">{s.hint}</div>
              </div>
              <button
                onClick={() => move(id, i - 1)}
                disabled={i === 0}
                aria-label={`Move ${s.label} up`}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
              >
                <ArrowUp className="size-3.5" />
              </button>
              <button
                onClick={() => move(id, i + 1)}
                disabled={i === layout.order.length - 1}
                aria-label={`Move ${s.label} down`}
                className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
              >
                <ArrowDown className="size-3.5" />
              </button>
              <button
                onClick={() => toggle(id)}
                aria-pressed={!hidden}
                title={hidden ? "Hidden: click to show" : "Shown: click to hide"}
                className={clsx(
                  "flex w-[72px] items-center justify-center gap-1 rounded-md px-2 py-1 text-xs",
                  hidden ? "bg-zinc-800 text-zinc-400 hover:text-zinc-200" : "bg-violet-600/20 text-violet-200 hover:bg-violet-600/30",
                )}
              >
                {hidden ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />} {hidden ? "Hidden" : "Shown"}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="mt-4 flex justify-between">
        <Button variant="ghost" onClick={onReset}>
          Reset to default
        </Button>
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      </div>
    </Modal>
  );
}
