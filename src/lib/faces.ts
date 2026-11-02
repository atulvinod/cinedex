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

/** A person's video as a card: play starts where they appear. */
export function fromAppearance(a: Appearance): CardItem {
  // Keyed by appearance: after a merge a video can hold two of them.
  return { ...fromLibrary(a.video), key: `a${a.id}`, match: { atS: a.atS } };
}
