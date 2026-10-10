import { create } from "zustand";
import type { CardItem } from "./api/types";

function readViewMode(): "grid" | "list" {
  try {
    return localStorage.getItem("viewMode") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

interface Toast {
  id: number;
  message: string;
  kind: "info" | "error";
}

interface UiState {
  viewMode: "grid" | "list";
  setViewMode: (m: "grid" | "list") => void;

  /** Selected cards, keyed by CardItem.key, scoped to the current view. */
  selection: Map<string, CardItem>;
  anchorKey: string | null;
  setSelection: (items: CardItem[], anchorKey?: string | null) => void;
  clearSelection: () => void;

  toasts: Toast[];
  toast: (message: string, kind?: Toast["kind"]) => void;
  dismissToast: (id: number) => void;
}

let toastId = 0;

export const useUi = create<UiState>((set, get) => ({
  viewMode: readViewMode(),
  setViewMode: (viewMode) => {
    try {
      localStorage.setItem("viewMode", viewMode);
    } catch {
      /* storage unavailable */
    }
    set({ viewMode });
  },

  selection: new Map(),
  anchorKey: null,
  setSelection: (items, anchorKey) =>
    set({
      selection: new Map(items.map((i) => [i.key, i])),
      anchorKey: anchorKey === undefined ? get().anchorKey : anchorKey,
    }),
  clearSelection: () => set({ selection: new Map(), anchorKey: null }),

  toasts: [],
  toast: (message, kind = "info") => {
    const id = ++toastId;
    set({ toasts: [...get().toasts, { id, message, kind }] });
    setTimeout(() => get().dismissToast(id), kind === "error" ? 6000 : 3000);
  },
  dismissToast: (id) => set({ toasts: get().toasts.filter((t) => t.id !== id) }),
}));

export const toastError = (e: unknown) => useUi.getState().toast(String(e), "error");
