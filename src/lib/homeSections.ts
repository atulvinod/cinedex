import { useState } from "react";

/** Sections of the Home page, in their default order. */
export const HOME_SECTIONS = [
  { id: "week", label: "This week", hint: "Watch time, streak and new videos" },
  { id: "continue", label: "Continue watching", hint: "Videos you stopped part-way through" },
  { id: "watchlist", label: "Watchlist", hint: "Videos and folders you saved to watch later" },
  { id: "added", label: "Recently added", hint: "The newest videos in your library" },
  { id: "unknown", label: "Who's in these?", hint: "New videos with faces Cinedex couldn't match to anyone you've named" },
  { id: "people", label: "People you've watched", hint: "Who's in the videos you watched lately" },
  { id: "smart", label: "Smart labels", hint: "A row for each of your first smart labels" },
  { id: "rediscover", label: "Rediscover", hint: "Old videos you've never watched" },
  { id: "recent", label: "Recently watched", hint: "Your watch history" },
] as const;

export type HomeSectionId = (typeof HOME_SECTIONS)[number]["id"];

export interface HomeLayout {
  order: HomeSectionId[];
  hidden: HomeSectionId[];
}

const KEY = "homeSections";
const DEFAULT: HomeLayout = { order: HOME_SECTIONS.map((s) => s.id), hidden: [] };
const known = new Set<string>(DEFAULT.order);

function read(): HomeLayout {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<HomeLayout> | null;
    if (!saved) return DEFAULT;
    const order = (saved.order ?? []).filter((id): id is HomeSectionId => known.has(id));
    // Sections added in a later version go where they belong by default.
    for (const id of DEFAULT.order) {
      if (!order.includes(id)) order.splice(Math.min(DEFAULT.order.indexOf(id), order.length), 0, id);
    }
    return { order, hidden: (saved.hidden ?? []).filter((id): id is HomeSectionId => known.has(id)) };
  } catch {
    return DEFAULT;
  }
}

/** Which Home sections show and in what order; remembered on this PC. */
export function useHomeLayout() {
  const [layout, setLayoutState] = useState<HomeLayout>(read);
  const setLayout = (next: HomeLayout) => {
    setLayoutState(next);
    try {
      localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
      /* storage unavailable */
    }
  };
  return { layout, setLayout, reset: () => setLayout(DEFAULT) };
}
