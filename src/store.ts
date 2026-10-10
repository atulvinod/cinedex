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

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem("sidebarOpen") !== "false";
  } catch {
    return true;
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

  sidebarOpen: boolean;
  toggleSidebar: () => void;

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

  sidebarOpen: readSidebarOpen(),
  toggleSidebar: () => {
    const sidebarOpen = !get().sidebarOpen;
    try {
      localStorage.setItem("sidebarOpen", String(sidebarOpen));
    } catch {
      /* storage unavailable */
    }
    set({ sidebarOpen });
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
