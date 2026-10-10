import type { CardItem, FolderEntry } from "../api/types";

export type SortKey = "name" | "created" | "modified" | "watched" | "duration" | "size";
export type SortDir = "asc" | "desc";

export const SORT_OPTIONS: { key: SortKey; label: string; defaultDir: SortDir; asc: string; desc: string }[] = [
  { key: "name", label: "Name", defaultDir: "asc", asc: "A → Z", desc: "Z → A" },
  { key: "created", label: "Date added", defaultDir: "desc", asc: "Oldest first", desc: "Newest first" },
  { key: "modified", label: "Date modified", defaultDir: "desc", asc: "Oldest first", desc: "Newest first" },
  { key: "watched", label: "Recently watched", defaultDir: "desc", asc: "Longest ago first", desc: "Most recent first" },
  { key: "duration", label: "Duration", defaultDir: "desc", asc: "Shortest first", desc: "Longest first" },
  { key: "size", label: "Size", defaultDir: "desc", asc: "Smallest first", desc: "Largest first" },
];

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const byName = (a: string, b: string) => collator.compare(a, b);

function videoValue(item: CardItem, key: SortKey): number | null {
  switch (key) {
    case "created":
      return item.created;
    case "modified":
      return item.mtime;
    case "watched":
      return item.video?.lastWatchedAt ? Date.parse(item.video.lastWatchedAt) : null;
    case "duration":
      return item.video?.durationS ?? null;
    case "size":
      return item.size;
    default:
      return null;
  }
}

/** Sort by a value; items without one go last in either direction, ties fall back to name. */
function sortByValue<T>(items: T[], value: (t: T) => number | null, name: (t: T) => string, dir: SortDir): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    if (va == null || vb == null) {
      if (va != null) return -1;
      if (vb != null) return 1;
    } else if (va !== vb) {
      return (va - vb) * sign;
    }
    return byName(name(a), name(b));
  });
}

export function sortVideos(items: CardItem[], key: SortKey, dir: SortDir): CardItem[] {
  if (key === "name") return [...items].sort((a, b) => byName(a.name, b.name) * (dir === "asc" ? 1 : -1));
  return sortByValue(items, (i) => videoValue(i, key), (i) => i.name, dir);
}

/** Folders follow the date sorts; for anything else they stay alphabetical. */
export function sortFolders(folders: FolderEntry[], key: SortKey, dir: SortDir): FolderEntry[] {
  if (key === "created") return sortByValue(folders, (f) => f.created, (f) => f.name, dir);
  if (key === "modified") return sortByValue(folders, (f) => f.mtime, (f) => f.name, dir);
  const sign = key === "name" && dir === "desc" ? -1 : 1;
  return [...folders].sort((a, b) => byName(a.name, b.name) * sign);
}
