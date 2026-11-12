import { convertFileSrc } from "@tauri-apps/api/core";
import { useQuery } from "@tanstack/react-query";
import { api } from "../api";
import type { Appearance, CardItem, Person } from "../api/types";
import { fromLibrary } from "./format";

/** Face indexing status; kept current by the backend's `faces-status` events. */
export function useFacesStatus() {
  return useQuery({ queryKey: ["faces-status"], queryFn: api.facesStatus, staleTime: Infinity });
}

export const faceUrl = (name: string) => convertFileSrc(name, "thumb");

export const personName = (p: Pick<Person, "id" | "name">) => p.name ?? `Person ${p.id}`;

/** Initials for a person when they don't have a detected face picture yet. */
export function personInitials(name: string | null | undefined): string {
  if (!name) return "?";
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

/** A person's video as a card: play starts where they appear (or normally when tagged by hand). */
export function fromAppearance(a: Appearance): CardItem {
  // Keyed by appearance: after a merge a video can hold two of them.
  return { ...fromLibrary(a.video), key: `a${a.id}`, match: a.atS > 0 ? { atS: a.atS } : undefined };
}

/** The words of a search that aren't filters like `tag:` or `is:`. */
export function plainSearchWords(q: string): string {
  return (q.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [])
    .filter((t) => !/^-?[a-z]+:/i.test(t))
    .join(" ")
    .replace(/"/g, "")
    .trim();
}

/** Named, visible people whose name holds every word of `text`; best matches first. */
export function usePeopleMatching(text: string, limit = 8) {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const { data: people = [] } = useQuery({
    queryKey: ["people", "all"],
    queryFn: api.listPeople,
    enabled: words.length > 0,
    staleTime: 60_000,
  });
  if (!words.length) return [];
  const phrase = words.join(" ");
  const rank = (name: string) => (name.startsWith(phrase) ? 0 : name.split(/\s+/).some((w) => w.startsWith(words[0])) ? 1 : 2);
  return people
    .filter((p) => p.name && !p.hidden && words.every((w) => p.name!.toLowerCase().includes(w)))
    .sort((a, b) => rank(a.name!.toLowerCase()) - rank(b.name!.toLowerCase()) || b.videos - a.videos)
    .slice(0, limit);
}
