export interface Tag {
  id: number;
  name: string;
  color: string;
}

export interface TagWithCount extends Tag {
  count: number;
  peopleCount: number;
  /** Up to three fingerprints of tagged videos that have thumbnails. */
  thumbs: string[];
}

export interface LibraryVideo {
  id: number;
  fingerprint: string;
  filename: string;
  path: string | null;
  online: boolean;
  size: number;
  mtime: number | null;
  /** File creation time; null when the file isn't reachable. */
  created: number | null;
  durationS: number | null;
  width: number | null;
  height: number | null;
  codec: string | null;
  isWatched: boolean;
  lastPositionS: number | null;
  lastWatchedAt: string | null;
  tags: Tag[];
  thumb: string | null;
}

export interface Drive {
  path: string;
  label: string;
  kind: "removable" | "fixed" | "network" | "optical" | "ram";
  /** Capacity and free space in bytes; null when Windows can't report them. */
  totalBytes: number | null;
  freeBytes: number | null;
}

export interface FolderEntry {
  name: string;
  path: string;
  /** Unix seconds. */
  created: number | null;
  mtime: number | null;
}

export interface SubFile {
  name: string;
  path: string;
  lang: string | null;
}

export interface VideoFile {
  name: string;
  path: string;
  size: number;
  mtime: number | null;
  created: number | null;
  subtitles: SubFile[];
  video: LibraryVideo | null;
}

export interface DirListing {
  path: string;
  parent: string | null;
  folders: FolderEntry[];
  videos: VideoFile[];
  subtitles: SubFile[];
}

export interface HomeData {
  continueWatching: LibraryVideo[];
  recent: LibraryVideo[];
  /** Newest to the library first. */
  recentlyAdded: LibraryVideo[];
  addedThisWeek: number;
  /** Files over a year old that were never played; a different handful each day. */
  rediscover: LibraryVideo[];
}

export interface ToolStatus {
  name: string;
  path: string | null;
  configured: string | null;
}

export interface Favorite {
  id: number;
  path: string;
  label: string;
}

/** What the UI cards render — a folder file (maybe not indexed yet) or a library video. */
export interface CardItem {
  key: string;
  name: string;
  path: string | null;
  videoId: number | null;
  video: LibraryVideo | null;
  subtitles: SubFile[];
  /** Folder listings know a video's paired subtitles; library views (Home, Search…) don't. */
  source: "folder" | "library";
  /** From a visual search: the moment that matched, shown on the card and played from. */
  match?: {
    /** The matching frame, shown instead of the thumbnail. */
    frameUrl?: string;
    atS: number;
  };
  size: number;
  /** Unix seconds; null for library items not seen in a folder listing. */
  created: number | null;
  mtime: number | null;
}

export interface ScanStatus {
  active: boolean;
  root: string | null;
  currentFolder: string | null;
  foldersScanned: number;
  videosFound: number;
  newVideos: number;
  queued: number;
}

export interface RenameResult {
  newPath: string;
  renamedSubtitles: number;
  failed: string[];
}

export interface DeleteResult {
  deleted: number;
  subtitlesDeleted: number;
  failed: string[];
}

export interface WatchFolder {
  path: string;
  name: string;
  exists: boolean;
  videoCount: number;
}

export interface Playlist {
  id: number;
  name: string;
  position: number;
  createdAt: string;
  itemCount: number;
  doneCount: number;
  isDefault: boolean;
}

export interface PlaylistMembership {
  playlistId: number;
  videoIds: number[];
  folders: string[];
}

export interface WatchItem {
  id: number;
  playlistId: number;
  done: boolean;
  addedAt: string;
  video: LibraryVideo | null;
  folder: WatchFolder | null;
}

export interface FolderPreview {
  path: string;
  /** Fingerprint of the preview video, once its thumbnail exists. */
  thumb: string | null;
  videoCount: number;
  totalSize: number;
  folderCount: number;
}

export interface FolderContents {
  files: number;
  videos: number;
  folders: number;
  totalSize: number;
}

export interface BackupSummary {
  videos: number;
  labels: number;
  labelled: number;
  watchlist: number;
  history: number;
  favorites: number;
  created: string | null;
}

export interface BackupStatus {
  dir: string;
  lastAuto: string | null;
  autoCount: number;
  keep: number;
}

export interface RestoreResult {
  summary: BackupSummary;
  safetyCopy: string;
}

export interface DuplicateCopy {
  path: string;
  exists: boolean;
  driveOffline: boolean;
  created: number | null;
  mtime: number | null;
}

export interface DuplicateGroup {
  video: LibraryVideo;
  copies: DuplicateCopy[];
  reclaimable: number;
}

export type IndexState = "stopped" | "paused" | "running";

export interface VisualStatus {
  model: "missing" | "downloading" | "ready";
  downloaded: number;
  downloadTotal: number;
  /** Indexing is switched on (true when `state === "running"`). */
  enabled: boolean;
  state: IndexState;
  working: boolean;
  indexed: number;
  total: number;
  offline: number;
  missing: number;
  failed: number;
  current: string | null;
  secondsPerVideo: number | null;
  gpu: boolean | null;
  gpuName: string | null;
  error: string | null;
  dupScanning: boolean;
  dupDone: number;
  dupTotal: number;
}

export interface FacesStatus {
  model: "missing" | "downloading" | "ready";
  downloaded: number;
  downloadTotal: number;
  enabled: boolean;
  state: IndexState;
  working: boolean;
  indexed: number;
  total: number;
  offline: number;
  missing: number;
  failed: number;
  current: string | null;
  secondsPerVideo: number | null;
  gpu: boolean | null;
  error: string | null;
}

export interface Person {
  id: number;
  name: string | null;
  hidden: boolean;
  videos: number;
  faces: number;
  /** `thumb://` name of their clearest face. */
  cover: string;
  /** Labels assigned directly to this person's profile. */
  tags: Tag[];
}

/** A named person at a glance, for their card on the People page. */
export interface PersonSummary {
  person: Person;
  watched: number;
  totalSeconds: number;
  lastWatchedAt: string | null;
  topLabel: Tag | null;
  /** Fingerprints of a few of their videos with thumbnails. */
  thumbs: string[];
  /** Their unwatched video with the most screen time, and when they appear in it. */
  next: { video: LibraryVideo; atS: number } | null;
}

/** Someone who shares videos with a person. */
export interface Companion {
  person: Person;
  together: number;
}

/** A recently added video whose people didn't match anyone you've named. */
export interface UnknownFaces {
  video: LibraryVideo;
  people: VideoPerson[];
}

/** Someone in the videos you watched lately. */
export interface RecentPerson {
  person: Person;
  lastWatchedAt: string;
  /** How many of their videos you've watched. */
  watched: number;
}

/** A likely name for someone, found in `videos` of the `of` file and folder names of their videos. */
export interface NameSuggestion {
  name: string;
  videos: number;
  of: number;
}

/** Another person and how alike their faces are (average similarity, 0–1). */
export interface SimilarPerson {
  person: Person;
  similarity: number;
}

/** Someone found in a particular video. */
export interface VideoPerson {
  personId: number;
  name: string | null;
  face: string;
  atS: number;
}

/** One person in one video. */
export interface Appearance {
  id: number;
  video: LibraryVideo;
  face: string;
  atS: number;
  faces: number;
}

export interface VisualHit {
  video: LibraryVideo;
  /** `thumb://` name of the best-matching frame. */
  frame: string;
  atS: number;
  score: number;
}

/** Everything the detail panel shows about one video. */
export interface VideoDetails {
  video: LibraryVideo;
  /** When Cinedex first saw it (RFC 3339). */
  firstSeen: string;
  plays: number;
  /** Most recent first; `seconds` is how long the player was open, up to the video's length. */
  history: { startedAt: string; seconds: number }[];
  /** Other places the identical file is right now. */
  copies: string[];
  /** Probably the same video in other files, each `path` on disk. */
  versions: LibraryVideo[];
  /** A subtitle linked by hand, loaded whenever the video plays; `exists` is false if the file is gone. */
  subtitleLink: { path: string; exists: boolean } | null;
}

/** Different videos that are probably the same one; best copy first, each `path` on disk. */
export interface SimilarGroup {
  videos: LibraryVideo[];
  reclaimable: number;
  crossDrive: boolean;
  visualSimilarity: number | null;
  nameMatched: boolean;
}

export interface DriveUsage {
  letter: string;
  label: string | null;
  kind: string | null;
  totalBytes: number | null;
  freeBytes: number | null;
  lastSeen: string | null;
  videos: number;
  unwatched: number;
  totalSeconds: number;
  unwatchedSeconds: number;
  onlyHere: number;
  labelledOnlyHere: number;
  totalSize: number;
  favorites: number;
  watchlist: number;
  connected: boolean;
}

export interface LibraryHealth {
  orphanThumbs: number;
  orphanThumbBytes: number;
  pathlessOrphans: number;
}

export interface HealthCleanup {
  filesRemoved: number;
  bytesFreed: number;
  orphansRemoved: number;
}

export interface RepointCheck {
  sampled: number;
  found: number;
}

export interface SmartLabel {
  id: number;
  name: string;
  query: string;
  color: string;
  count: number;
}

export interface WatchStats {
  weeks: { start: string; seconds: number; sessions: number }[];
  thisWeekSeconds: number;
  lastWeekSeconds: number;
  totalSeconds: number;
  sessions: number;
  videosStarted: number;
  videosFinished: number;
  streakDays: number;
  libraryVideos: number;
  libraryUnwatched: number;
  librarySize: number;
  librarySeconds: number;
  topLabels: { id: number; name: string; color: string; seconds: number; videos: number }[];
  mostPlayed: { video: LibraryVideo; sessions: number; seconds: number }[];
  resolutions: { label: string; count: number }[];
}

/** A library entry whose drive is connected but whose file is gone. */
export interface MissingFile {
  path: string;
  videoId: number;
  filename: string;
  size: number;
  labelled: boolean;
  watched: boolean;
  /** Another copy is still known, so its labels and history stay. */
  otherCopy: boolean;
}

/** A connected drive where most files look gone; maybe a different disk took its letter. */
export interface HeldBackDrive {
  letter: string;
  missing: number;
  total: number;
}

export interface MissingReport {
  files: MissingFile[];
  heldBack: HeldBackDrive[];
}

export interface MissingCleanup {
  files: number;
  videos: number;
}
