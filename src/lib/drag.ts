import { startDrag } from "@crabnebula/tauri-plugin-drag";
import type React from "react";
import { toastError } from "../store";

const DRAG_THRESHOLD_PX = 5;
const iconCache = new Map<string, string>();

/** Small "label" badge drawn on a canvas, used as the drag preview (the plugin needs a PNG). */
function dragIcon(label: string): string {
  const cached = iconCache.get(label);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  ctx.font = "600 13px 'Segoe UI', sans-serif";
  const w = Math.ceil(ctx.measureText(label).width) + 20;
  canvas.width = w;
  canvas.height = 26;
  ctx.fillStyle = "#7c3aed";
  ctx.beginPath();
  ctx.roundRect(0, 0, w, 26, 6);
  ctx.fill();
  ctx.font = "600 13px 'Segoe UI', sans-serif";
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "middle";
  ctx.fillText(label, 10, 14);
  const url = canvas.toDataURL("image/png");
  iconCache.set(label, url);
  return url;
}

/**
 * Mouse-down handler that starts a native OS file drag (e.g. onto VLC or Explorer)
 * once the pointer moves a few pixels. Plain clicks still behave normally.
 */
export function dragOutHandler(paths: string[], label: string) {
  return (e: React.MouseEvent) => {
    if (e.button !== 0 || !paths.length) return;
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;

    const cleanup = () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", cleanup);
    };
    const onMove = (m: MouseEvent) => {
      if (Math.hypot(m.clientX - startX, m.clientY - startY) < DRAG_THRESHOLD_PX) return;
      cleanup();
      // Don't let a stray click at the end of the drag select or open the card underneath.
      const swallowClick = (c: MouseEvent) => c.stopPropagation();
      window.addEventListener("click", swallowClick, { capture: true });
      startDrag({ item: paths, icon: dragIcon(label) })
        .catch(toastError)
        .finally(() => setTimeout(() => window.removeEventListener("click", swallowClick, { capture: true }), 100));
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", cleanup);
  };
}
