import { invoke } from "@tauri-apps/api/core";
import type {
  BackupStatus,
  BackupSummary,
  DeleteResult,
  DirListing,
  DuplicateGroup,
  Drive,
  DriveUsage,
  Favorite,
  FolderContents,
  FolderEntry,
  FolderPreview,
  HomeData,
  LibraryVideo,
  RenameResult,
  RepointCheck,
  RestoreResult,
  ScanStatus,
  SimilarGroup,
  SmartLabel,
  Tag,
  TagWithCount,
  VideoDetails,
  Appearance,
  Companion,
  FacesStatus,
  NameSuggestion,
  Person,
  PersonSummary,
  RecentPerson,
  UnknownFaces,
  SimilarPerson,
  VideoPerson,
  VisualHit,
  VisualStatus,
  WatchItem,
  WatchStats,
  ToolStatus,
} from "./types";

export const api = {
  listDrives: () => invoke<Drive[]>("list_drives"),
  listDir: (path: string) => invoke<DirListing>("list_dir", { path }),
  listSubfolders: (path: string) => invoke<FolderEntry[]>("list_subfolders", { path }),
  folderPreviews: (paths: string[]) => invoke<FolderPreview[]>("folder_previews", { paths }),
  searchFolders: (text: string) => invoke<string[]>("search_folders", { text }),
  revealInExplorer: (path: string) => invoke<void>("reveal_in_explorer", { path }),
  openInExplorer: (path: string) => invoke<void>("open_in_explorer", { path }),
  renameFile: (path: string, newName: string, withSubtitles: boolean) =>
    invoke<RenameResult>("rename_file", { path, newName, withSubtitles }),
  deleteFiles: (paths: string[], withSubtitles: boolean) => invoke<DeleteResult>("delete_files", { paths, withSubtitles }),
  folderContents: (paths: string[]) => invoke<FolderContents>("folder_contents", { paths }),
  deleteFolders: (paths: string[]) => invoke<DeleteResult>("delete_folders", { paths }),

  getVideo: (id: number) => invoke<LibraryVideo | null>("get_video", { id }),
  indexPaths: (paths: string[]) => invoke<number[]>("index_paths", { paths }),
  setWatched: (videoIds: number[], watched: boolean) => invoke<void>("set_watched", { videoIds, watched }),
  ensureMedia: (videoIds: number[]) => invoke<void>("ensure_media", { videoIds }),
  listDuplicates: () => invoke<DuplicateGroup[]>("list_duplicates"),
  listSimilar: () => invoke<SimilarGroup[]>("list_similar"),
  getShellMenu: () => invoke<boolean>("get_shell_menu"),
  setShellMenu: (enabled: boolean) => invoke<void>("set_shell_menu", { enabled }),
  getAutostart: () => invoke<boolean>("get_autostart"),
  setAutostart: (enabled: boolean) => invoke<void>("set_autostart", { enabled }),
  facesStatus: () => invoke<FacesStatus>("faces_status"),
  facesDownloadModel: () => invoke<void>("faces_download_model"),
  facesCancelDownload: () => invoke<void>("faces_cancel_download"),
  facesSetEnabled: (enabled: boolean) => invoke<void>("faces_set_enabled", { enabled }),
  listPeople: () => invoke<Person[]>("list_people"),
  getPerson: (id: number) => invoke<Person | null>("get_person", { id }),
  personAppearances: (id: number) => invoke<Appearance[]>("person_appearances", { id }),
  unknownFaces: () => invoke<UnknownFaces[]>("unknown_faces"),
  peopleSummaries: () => invoke<PersonSummary[]>("people_summaries"),
  personCompanions: (id: number) => invoke<Companion[]>("person_companions", { id }),
  recentlyWatchedPeople: () => invoke<RecentPerson[]>("recently_watched_people"),
  nameSuggestions: (id: number) => invoke<NameSuggestion[]>("name_suggestions", { id }),
  similarPeople: (id: number) => invoke<SimilarPerson[]>("similar_people", { id }),
  peopleInVideo: (videoId: number) => invoke<VideoPerson[]>("people_in_video", { videoId }),
  renamePerson: (id: number, name: string | null) => invoke<void>("rename_person", { id, name }),
  hidePerson: (id: number, hidden: boolean) => invoke<void>("hide_person", { id, hidden }),
  mergePeople: (into: number, others: number[]) => invoke<void>("merge_people", { into, others }),
  splitAppearance: (appearanceId: number) => invoke<number>("split_appearance", { appearanceId }),
  visualStatus: () => invoke<VisualStatus>("visual_status"),
  visualDownloadModel: () => invoke<void>("visual_download_model"),
  visualCancelDownload: () => invoke<void>("visual_cancel_download"),
  visualSetEnabled: (enabled: boolean) => invoke<void>("visual_set_enabled", { enabled }),
  visualSearch: (query: string) => invoke<VisualHit[]>("visual_search", { query }),
  visualSimilar: (videoId: number) => invoke<VisualHit[]>("visual_similar", { videoId }),
  videoDetails: (id: number) => invoke<VideoDetails | null>("video_details", { id }),
  folderSubtitles: (videoPath: string) =>
    invoke<{ name: string; path: string; matches: boolean; lang: string | null }[]>("folder_subtitles", { videoPath }),
  linkSubtitle: (videoId: number, path: string) => invoke<void>("link_subtitle", { videoId, path }),
  unlinkSubtitle: (videoId: number) => invoke<void>("unlink_subtitle", { videoId }),
  shuffleRediscover: (seed: number) => invoke<LibraryVideo[]>("shuffle_rediscover", { seed }),
  previewFrames: (id: number) => invoke<{ name: string; atS: number }[]>("preview_frames", { id }),
  dismissSimilar: (ids: number[]) => invoke<void>("dismiss_similar", { ids }),
  mergeVideos: (keep: number, others: number[]) => invoke<void>("merge_videos", { keep, others }),
  watchStats: () => invoke<WatchStats>("watch_stats"),

  listTags: () => invoke<TagWithCount[]>("list_tags"),
  createTag: (name: string, color?: string) => invoke<Tag>("create_tag", { name, color }),
  updateTag: (id: number, changes: { name?: string; color?: string }) =>
    invoke<void>("update_tag", { id, ...changes }),
  deleteTag: (id: number) => invoke<void>("delete_tag", { id }),
  mergeTags: (source: number, target: number) => invoke<void>("merge_tags", { source, target }),
  addTags: (videoIds: number[], tagIds: number[]) => invoke<void>("add_tags", { videoIds, tagIds }),
  removeTags: (videoIds: number[], tagIds: number[]) => invoke<void>("remove_tags", { videoIds, tagIds }),
  tagFolders: (folders: string[], tagIds: number[], recursive: boolean) =>
    invoke<number>("tag_folders", { folders, tagIds, recursive }),
  videosByTag: (tagId: number) => invoke<LibraryVideo[]>("videos_by_tag", { tagId }),

  search: (query: string) => invoke<LibraryVideo[]>("search", { query }),

  getHome: () => invoke<HomeData>("get_home"),
  removeFromHistory: (videoId: number) => invoke<void>("remove_from_history", { videoId }),
  clearHistory: () => invoke<void>("clear_history"),

  play: (args: { path?: string; videoId?: number; subtitle?: string; fromStart?: boolean; startS?: number }) =>
    invoke<void>("play", args),

  getSettings: () => invoke<Record<string, string>>("get_settings"),
  setSettings: (values: Record<string, string>) => invoke<void>("set_settings", { values }),
  toolStatus: () => invoke<ToolStatus[]>("tool_status"),
  thumbnailCacheSize: () => invoke<number>("thumbnail_cache_size"),
  clearThumbnailCache: () => invoke<void>("clear_thumbnail_cache"),

  listFavorites: () => invoke<Favorite[]>("list_favorites"),
  addFavorite: (path: string) => invoke<void>("add_favorite", { path }),
  removeFavorite: (path: string) => invoke<void>("remove_favorite", { path }),

  scanFolder: (path: string) => invoke<void>("scan_folder", { path }),
  scanFavorites: () => invoke<number>("scan_favorites"),
  scanStatus: () => invoke<ScanStatus>("scan_status"),

  listWatchlist: () => invoke<WatchItem[]>("list_watchlist"),
  addToWatchlist: (videoIds: number[], folders: string[]) => invoke<number>("add_to_watchlist", { videoIds, folders }),
  removeFromWatchlist: (sel: { ids?: number[]; videoIds?: number[]; folders?: string[] }) =>
    invoke<void>("remove_from_watchlist", { ids: sel.ids ?? [], videoIds: sel.videoIds ?? [], folders: sel.folders ?? [] }),
  setWatchlistDone: (id: number, done: boolean) => invoke<void>("set_watchlist_done", { id, done }),
  reorderWatchlist: (ids: number[]) => invoke<void>("reorder_watchlist", { ids }),
  clearWatchlist: (onlyDone: boolean) => invoke<void>("clear_watchlist", { onlyDone }),

  listSmartLabels: () => invoke<SmartLabel[]>("list_smart_labels"),
  createSmartLabel: (name: string, query: string, color?: string) => invoke<SmartLabel>("create_smart_label", { name, query, color }),
  updateSmartLabel: (id: number, changes: { name?: string; query?: string; color?: string }) =>
    invoke<void>("update_smart_label", { id, ...changes }),
  deleteSmartLabel: (id: number) => invoke<void>("delete_smart_label", { id }),

  driveOverview: () => invoke<DriveUsage[]>("drive_overview"),
  checkRepoint: (from: string, to: string) => invoke<RepointCheck>("check_repoint", { from, to }),
  repointDrive: (from: string, to: string) => invoke<number>("repoint_drive", { from, to }),
  forgetDrive: (letter: string) => invoke<number>("forget_drive", { letter }),

  backupStatus: () => invoke<BackupStatus>("backup_status"),
  createBackup: (path: string) => invoke<BackupSummary>("create_backup", { path }),
  inspectBackup: (path: string) => invoke<BackupSummary>("inspect_backup", { path }),
  restoreBackup: (path: string) => invoke<RestoreResult>("restore_backup", { path }),
};

/** Resolve video ids for cards, fingerprinting any files not yet in the library. */
export async function resolveVideoIds(items: { videoId: number | null; path: string | null }[]) {
  const known = items.filter((i) => i.videoId != null).map((i) => i.videoId!);
  const missing = items.filter((i) => i.videoId == null && i.path).map((i) => i.path!);
  const fresh = missing.length ? await api.indexPaths(missing) : [];
  return [...known, ...fresh];
}
