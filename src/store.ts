import { create } from "zustand";
import type { CardItem } from "./api/types";
import { SORT_OPTIONS, type SortDir, type SortKey } from "./lib/sort";

function readViewMode(): "grid" | "list" {
  try {
    return localStorage.getItem("viewMode") === "list" ? "list" : "grid";
  } catch {
    return "grid";
  }
}

/** Pages that remember their own sort. */
export type SortScope = "folder" | "label";
export interface SortPref {
  key: SortKey;
  dir: SortDir;
}

// The folder view predates scopes, so it keeps its original storage keys.
const SORT_STORAGE: Record<SortScope, [string, string]> = {
  folder: ["sortKey", "sortDir"],
  label: ["labelSortKey", "labelSortDir"],
};

function readSort(scope: SortScope): SortPref {
  try {
    const [k, d] = SORT_STORAGE[scope];
    const key = localStorage.getItem(k) as SortKey | null;
    const dir = localStorage.getItem(d);
    if (key && SORT_OPTIONS.some((o) => o.key === key) && (dir === "asc" || dir === "desc")) return { key, dir };
  } catch {
    /* storage unavailable */
  }
  return { key: "name", dir: "asc" };
}

/** Card width (videos and folders, on every page), set with the size slider. */
export const CARD_SIZE = { min: 160, max: 360, default: 224 };

function readCardSize(): number {
  try {
    const saved = Number(localStorage.getItem("cardSize"));
    if (saved >= CARD_SIZE.min && saved <= CARD_SIZE.max) return saved;
    // Sizes used to be per page; start from the folder view's.
    const old = JSON.parse(localStorage.getItem("cardSizes") ?? "{}")?.browse;
    return typeof old === "number" ? old : CARD_SIZE.default;
  } catch {
    return CARD_SIZE.default;
  }
}

function readSidebarPinned(): boolean {
  try {
    return localStorage.getItem("sidebarPinned") === "true";
  } catch {
    return false;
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

  /** The floating sidebar is showing (when not pinned). */
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  /** Docked beside the page instead of floating; remembered across restarts. */
  sidebarPinned: boolean;
  setSidebarPinned: (pinned: boolean) => void;

  /** Minimum card width in px, remembered across restarts. */
  cardSize: number;
  setCardSize: (px: number) => void;

  /** Sort per page, remembered across restarts. */
  sorts: Record<SortScope, SortPref>;
  setSort: (scope: SortScope, pref: SortPref) => void;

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

  sidebarOpen: false,
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  sidebarPinned: readSidebarPinned(),
  setSidebarPinned: (sidebarPinned) => {
    try {
      localStorage.setItem("sidebarPinned", String(sidebarPinned));
    } catch {
      /* storage unavailable */
    }
    set({ sidebarPinned, sidebarOpen: false });
  },

  cardSize: readCardSize(),
  setCardSize: (px) => {
    try {
      localStorage.setItem("cardSize", String(px));
    } catch {
      /* storage unavailable */
    }
    set({ cardSize: px });
  },

  sorts: { folder: readSort("folder"), label: readSort("label") },
  setSort: (scope, pref) => {
    try {
      const [k, d] = SORT_STORAGE[scope];
      localStorage.setItem(k, pref.key);
      localStorage.setItem(d, pref.dir);
    } catch {
      /* storage unavailable */
    }
    set({ sorts: { ...get().sorts, [scope]: pref } });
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
