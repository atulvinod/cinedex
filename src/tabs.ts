import { NavigationType, createPath, type To } from "react-router-dom";
import { create } from "zustand";

export interface TabEntry {
  /** Unique per history visit so scroll restoration maps cleanly to each entry. */
  key: string;
  /** App-internal route, e.g. "/" or "/browse?path=F%3A%5CMovies". */
  url: string;
}

export interface Tab {
  id: string;
  entries: TabEntry[];
  index: number;
  pinned: boolean;
}

const MAX_CLOSED = 20;

let nextSeq = 1;
const uid = (prefix: string) => `${prefix}${nextSeq++}`;

export function normalizeUrl(to: To): string {
  const raw = typeof to === "string" ? to : createPath(to);
  if (!raw) return "/";
  return raw.startsWith("/") ? raw : `/${raw}`;
}

function makeEntry(url: string): TabEntry {
  return { key: uid("k"), url: normalizeUrl(url) };
}

function makeTab(url = "/", pinned = false): Tab {
  return { id: uid("t"), entries: [makeEntry(url)], index: 0, pinned };
}

export function currentEntryOf(tab: Tab): TabEntry {
  return tab.entries[tab.index] ?? tab.entries[0];
}

interface TabsState {
  tabs: Tab[];
  activeId: string;
  navigationType: NavigationType;
  /** Most recently closed tabs at the end (for Ctrl+Shift+T). */
  closedStack: Tab[];

  navigate: (to: To, opts?: { replace?: boolean }) => void;
  go: (delta: number) => void;
  openTab: (url?: string, opts?: { background?: boolean; afterActive?: boolean }) => string;
  activateTab: (id: string) => void;
  closeTab: (id: string) => void;
  reopenClosedTab: () => void;
  duplicateTab: (id: string) => void;
  togglePinTab: (id: string) => void;
  closeOtherTabs: (id: string) => void;
  closeTabsToRight: (id: string) => void;
  reorderTab: (fromId: string, toIndex: number) => void;
  cycleTab: (delta: 1 | -1) => void;
  activateByNumber: (n: number) => void;
}

const initialTab = makeTab("/");

export const useTabs = create<TabsState>((set, get) => ({
  tabs: [initialTab],
  activeId: initialTab.id,
  navigationType: NavigationType.Pop,
  closedStack: [],

  navigate: (to, opts) => {
    const url = normalizeUrl(to);
    const { tabs, activeId } = get();
    const idx = tabs.findIndex((t) => t.id === activeId);
    if (idx < 0) return;
    const tab = tabs[idx];
    const cur = currentEntryOf(tab);
    if (!opts?.replace && cur.url === url) return;

    const entry = makeEntry(url);
    const entries = opts?.replace
      ? tab.entries.map((e, i) => (i === tab.index ? entry : e))
      : [...tab.entries.slice(0, tab.index + 1), entry];
    const nextTab: Tab = { ...tab, entries, index: opts?.replace ? tab.index : entries.length - 1 };
    const nextTabs = tabs.slice();
    nextTabs[idx] = nextTab;
    set({
      tabs: nextTabs,
      navigationType: opts?.replace ? NavigationType.Replace : NavigationType.Push,
    });
  },

  go: (delta) => {
    if (delta === 0) return;
    const { tabs, activeId } = get();
    const idx = tabs.findIndex((t) => t.id === activeId);
    if (idx < 0) return;
    const tab = tabs[idx];
    const nextIndex = Math.max(0, Math.min(tab.entries.length - 1, tab.index + delta));
    if (nextIndex === tab.index) return;
    const nextTabs = tabs.slice();
    nextTabs[idx] = { ...tab, index: nextIndex };
    set({ tabs: nextTabs, navigationType: NavigationType.Pop });
  },

  openTab: (url = "/", opts) => {
    const tab = makeTab(url);
    const { tabs, activeId } = get();
    const nextTabs = tabs.slice();
    if (opts?.afterActive) {
      const activeIdx = nextTabs.findIndex((t) => t.id === activeId);
      const pinnedCount = nextTabs.filter((t) => t.pinned).length;
      const insertAt = Math.max(pinnedCount, activeIdx + 1);
      nextTabs.splice(insertAt, 0, tab);
    } else {
      nextTabs.push(tab);
    }
    if (opts?.background) {
      set({ tabs: nextTabs });
    } else {
      set({ tabs: nextTabs, activeId: tab.id, navigationType: NavigationType.Push });
    }
    return tab.id;
  },

  activateTab: (id) => {
    const { tabs, activeId } = get();
    if (id === activeId || !tabs.some((t) => t.id === id)) return;
    set({ activeId: id, navigationType: NavigationType.Pop });
  },

  closeTab: (id) => {
    const { tabs, activeId, closedStack } = get();
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const closing = tabs[idx];

    // Closing the last remaining tab resets cleanly to Home instead of exiting the window.
    if (tabs.length === 1) {
      const cur = currentEntryOf(closing);
      if (cur.url === "/" && !closing.pinned && closing.entries.length === 1) return;
      const fresh = makeTab("/");
      const nextClosed = cur.url !== "/" ? [...closedStack, { ...closing, pinned: false }].slice(-MAX_CLOSED) : closedStack;
      set({ tabs: [fresh], activeId: fresh.id, navigationType: NavigationType.Replace, closedStack: nextClosed });
      return;
    }

    const nextTabs = tabs.filter((t) => t.id !== id);
    const nextActive =
      activeId === id ? nextTabs[Math.min(idx, nextTabs.length - 1)].id : activeId;
    const nextClosed = [...closedStack, { ...closing, pinned: false }].slice(-MAX_CLOSED);
    set({
      tabs: nextTabs,
      activeId: nextActive,
      navigationType: NavigationType.Pop,
      closedStack: nextClosed,
    });
  },

  reopenClosedTab: () => {
    const { tabs, closedStack } = get();
    if (!closedStack.length) return;
    const restored = closedStack[closedStack.length - 1];
    const tab: Tab = { ...restored, id: uid("t"), pinned: false };
    set({
      tabs: [...tabs, tab],
      activeId: tab.id,
      navigationType: NavigationType.Pop,
      closedStack: closedStack.slice(0, -1),
    });
  },

  duplicateTab: (id) => {
    const { tabs } = get();
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const source = tabs[idx];
    const url = currentEntryOf(source).url;
    const dup = makeTab(url);
    const nextTabs = tabs.slice();
    const pinnedCount = nextTabs.filter((t) => t.pinned).length;
    const insertAt = Math.max(pinnedCount, idx + 1);
    nextTabs.splice(insertAt, 0, dup);
    set({ tabs: nextTabs, activeId: dup.id, navigationType: NavigationType.Push });
  },

  togglePinTab: (id) => {
    const { tabs } = get();
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const target = tabs[idx];
    const pinned = !target.pinned;
    const rest = tabs.filter((t) => t.id !== id);
    const pinnedTabs = rest.filter((t) => t.pinned);
    const unpinnedTabs = rest.filter((t) => !t.pinned);
    const updated: Tab = { ...target, pinned };
    const nextTabs = pinned
      ? [...pinnedTabs, updated, ...unpinnedTabs]
      : [...pinnedTabs, updated, ...unpinnedTabs];
    set({ tabs: nextTabs });
  },

  closeOtherTabs: (id) => {
    const { tabs, closedStack } = get();
    if (!tabs.some((t) => t.id === id)) return;
    const removed = tabs.filter((t) => t.id !== id && !t.pinned);
    if (!removed.length) return;
    const nextTabs = tabs.filter((t) => t.id === id || t.pinned);
    const nextClosed = [...closedStack, ...removed.map((t) => ({ ...t, pinned: false }))].slice(-MAX_CLOSED);
    set({
      tabs: nextTabs,
      activeId: id,
      navigationType: NavigationType.Pop,
      closedStack: nextClosed,
    });
  },

  closeTabsToRight: (id) => {
    const { tabs, activeId, closedStack } = get();
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const removed = tabs.filter((t, i) => i > idx && !t.pinned);
    if (!removed.length) return;
    const removedIds = new Set(removed.map((t) => t.id));
    const nextTabs = tabs.filter((t) => !removedIds.has(t.id));
    const nextActive = removedIds.has(activeId) ? id : activeId;
    const nextClosed = [...closedStack, ...removed.map((t) => ({ ...t, pinned: false }))].slice(-MAX_CLOSED);
    set({
      tabs: nextTabs,
      activeId: nextActive,
      navigationType: NavigationType.Pop,
      closedStack: nextClosed,
    });
  },

  reorderTab: (fromId, toIndex) => {
    const { tabs } = get();
    const fromIdx = tabs.findIndex((t) => t.id === fromId);
    if (fromIdx < 0) return;
    const moving = tabs[fromIdx];
    const pinnedCount = tabs.filter((t) => t.pinned).length;
    const min = moving.pinned ? 0 : pinnedCount;
    const max = moving.pinned ? pinnedCount - 1 : tabs.length - 1;
    const clamped = Math.max(min, Math.min(max, toIndex));
    if (clamped === fromIdx) return;
    const nextTabs = tabs.slice();
    nextTabs.splice(fromIdx, 1);
    nextTabs.splice(clamped, 0, moving);
    set({ tabs: nextTabs });
  },

  cycleTab: (delta) => {
    const { tabs, activeId } = get();
    if (tabs.length < 2) return;
    const idx = tabs.findIndex((t) => t.id === activeId);
    const next = (idx + delta + tabs.length) % tabs.length;
    set({ activeId: tabs[next].id, navigationType: NavigationType.Pop });
  },

  activateByNumber: (n) => {
    const { tabs, activeId } = get();
    if (n < 1 || !tabs.length) return;
    const target = n >= 9 ? tabs[tabs.length - 1] : tabs[n - 1];
    if (!target || target.id === activeId) return;
    set({ activeId: target.id, navigationType: NavigationType.Pop });
  },
}));

/** Active tab selector helper. */
export function useActiveTab(): Tab {
  return useTabs((s) => s.tabs.find((t) => t.id === s.activeId) ?? s.tabs[0]);
}

/**
 * Convenience event handlers for non-<a> clickable items (folder rows, label cards, quick links).
 * Middle-click always opens in a background tab (and suppresses auto-scroll).
 */
export function middleClickTab(url: string) {
  return {
    onMouseDown: (e: React.MouseEvent) => {
      if (e.button === 1) e.preventDefault();
    },
    onAuxClick: (e: React.MouseEvent) => {
      if (e.button !== 1) return;
      e.preventDefault();
      e.stopPropagation();
      useTabs.getState().openTab(url, { background: true, afterActive: true });
    },
  };
}

/** Open `url` in a background tab when Ctrl/Cmd-clicking a clickable item; returns true if handled. */
export function handleCtrlNewTab(e: React.MouseEvent, url: string): boolean {
  if (!e.ctrlKey && !e.metaKey) return false;
  e.preventDefault();
  e.stopPropagation();
  useTabs.getState().openTab(url, { background: true, afterActive: true });
  return true;
}
