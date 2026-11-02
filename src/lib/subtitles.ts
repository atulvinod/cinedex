import { open } from "@tauri-apps/plugin-dialog";
import type { QueryClient } from "@tanstack/react-query";
import { api, resolveVideoIds } from "../api";
import type { CardItem } from "../api/types";
import { parentFolder } from "../components/Sidebar";
import { toastError, useUi } from "../store";

const SUBTITLE_FILTERS = [{ name: "Subtitles", extensions: ["srt", "ass", "ssa", "vtt", "sub"] }];

/** Link `path` to the video, so it loads every time the video is played. */
export async function linkSubtitle(qc: QueryClient, item: CardItem, path: string) {
  try {
    const [id] = item.videoId != null ? [item.videoId] : await resolveVideoIds([item]);
    await api.linkSubtitle(id, path);
    qc.invalidateQueries({ queryKey: ["video-details"] });
    useUi.getState().toast(`"${path.slice(path.lastIndexOf("\\") + 1)}" will load whenever this video plays`);
  } catch (e) {
    toastError(e);
  }
}

/** Ask for a subtitle file (starting in the video's folder) and link it. */
export async function pickAndLinkSubtitle(qc: QueryClient, item: CardItem) {
  const picked = await open({
    title: `Subtitle for ${item.name}`,
    multiple: false,
    directory: false,
    defaultPath: item.path ? parentFolder(item.path) : undefined,
    filters: SUBTITLE_FILTERS,
  });
  if (typeof picked === "string") await linkSubtitle(qc, item, picked);
}

export async function unlinkSubtitle(qc: QueryClient, videoId: number) {
  try {
    await api.unlinkSubtitle(videoId);
    qc.invalidateQueries({ queryKey: ["video-details"] });
  } catch (e) {
    toastError(e);
  }
}
