import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ArrowDown, ArrowUp, ArrowUpDown, Captions, Check, ChevronRight, Folder, FolderOpen, LayoutGrid, List, Loader2, ScanSearch, Star, Tags } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import type { CardItem } from "../api/types";
import { browseUrl } from "../components/Sidebar";
import { Button, EmptyState, Modal, Popover } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { dragOutHandler } from "../lib/drag";
import { fromFile } from "../lib/format";
import { SORT_OPTIONS, sortFolders, sortVideos } from "../lib/sort";
import { toastError, useUi } from "../store";

function Breadcrumbs({ path }: { path: string }) {
  const parts = path.split("\\").filter(Boolean);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-0.5 text-sm">
      {parts.map((p, i) => {
        const target = parts.slice(0, i + 1).join("\\") + (i === 0 ? "\\" : "");
        const last = i === parts.length - 1;
        return (
          <span key={target} className="flex items-center gap-0.5">
            {i > 0 && <ChevronRight className="size-3.5 text-zinc-600" />}
            <Link
              to={browseUrl(target)}
              className={clsx("rounded px-1.5 py-0.5", last ? "font-semibold text-zinc-100" : "text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100")}
            >
              {p}
            </Link>
          </span>
        );
      })}
    </div>
  );
}

function TagFolderDialog({ folder, onClose }: { folder: string; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useUi((s) => s.toast);
  const [recursive, setRecursive] = useState(false);
  const [busy, setBusy] = useState(false);
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const [chosen, setChosen] = useState<number[]>([]);
  const [newName, setNewName] = useState("");

  const run = async () => {
    setBusy(true);
    try {
      let ids = chosen;
      if (newName.trim()) ids = [...ids, (await api.createTag(newName.trim())).id];
      const n = await api.tagFolder(folder, ids, recursive);
      toast(`Tagged ${n} video${n === 1 ? "" : "s"}`);
      qc.invalidateQueries();
      onClose();
    } catch (e) {
      toastError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Tag every video in this folder" onClose={onClose}>
      <div className="mb-3 truncate text-xs text-zinc-500" title={folder}>
        {folder}
      </div>
      <div className="mb-3 flex max-h-48 flex-wrap gap-1.5 overflow-y-auto">
        {tags.map((t) => {
          const on = chosen.includes(t.id);
          return (
            <button
              key={t.id}
              onClick={() => setChosen(on ? chosen.filter((c) => c !== t.id) : [...chosen, t.id])}
              className={clsx("rounded-full border px-2.5 py-0.5 text-xs", on ? "text-white" : "border-zinc-700 text-zinc-400 hover:text-zinc-200")}
              style={on ? { backgroundColor: t.color, borderColor: t.color } : undefined}
            >
              {t.name}
            </button>
          );
        })}
      </div>
      <input
        value={newName}
        onChange={(e) => setNewName(e.target.value)}
        placeholder="…or create a new tag"
        className="mb-3 w-full rounded-md border border-zinc-700 bg-zinc-950 px-2.5 py-1.5 text-sm outline-none focus:border-violet-500"
      />
      <label className="flex items-center gap-2 text-sm text-zinc-300">
        <input type="checkbox" checked={recursive} onChange={(e) => setRecursive(e.target.checked)} className="accent-violet-500" />
        Include subfolders
      </label>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || (!chosen.length && !newName.trim())} onClick={run}>
          {busy && <Loader2 className="size-4 animate-spin" />} Apply tags
        </Button>
      </div>
    </Modal>
  );
}

function SortMenu() {
  const { sortKey, sortDir, setSort } = useUi();
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const current = SORT_OPTIONS.find((o) => o.key === sortKey)!;
  return (
    <>
      <div className="flex items-center">
        <Button
          variant="ghost"
          className="rounded-r-none"
          title="Sort by"
          onClick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            setAnchor({ x: r.left, y: r.bottom + 4 });
          }}
        >
          <ArrowUpDown className="size-4" /> {current.label}
        </Button>
        <button
          onClick={() => setSort(sortKey, sortDir === "asc" ? "desc" : "asc")}
          className="rounded-r-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          title={`${sortDir === "asc" ? current.asc : current.desc} (click to reverse)`}
        >
          {sortDir === "asc" ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
        </button>
      </div>
      {anchor && (
        <Popover x={anchor.x} y={anchor.y} onClose={() => setAnchor(null)} className="w-52 py-1 text-sm">
          {SORT_OPTIONS.map((o) => (
            <button
              key={o.key}
              onClick={() => {
                setSort(o.key, o.key === sortKey ? sortDir : o.defaultDir);
                setAnchor(null);
              }}
              className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-zinc-800"
            >
              <Check className={clsx("size-3.5 text-violet-400", o.key !== sortKey && "invisible")} />
              <span className="flex-1 text-zinc-200">{o.label}</span>
              <span className="text-xs text-zinc-500">{o.key === sortKey ? (sortDir === "asc" ? o.asc : o.desc) : ""}</span>
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

export function Browse() {
  const [params] = useSearchParams();
  const path = params.get("path") ?? "";
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { viewMode, setViewMode, sortKey, sortDir } = useUi();
  const [tagFolder, setTagFolder] = useState(false);

  const { data, error, isLoading } = useQuery({
    queryKey: ["dir", path],
    queryFn: () => api.listDir(path),
    enabled: !!path,
  });
  const { data: favorites = [] } = useQuery({ queryKey: ["favorites"], queryFn: api.listFavorites });

  // Arriving via "Go to folder": highlight that file and scroll it into view, once.
  const select = params.get("select")?.toLowerCase();
  const setSelection = useUi((s) => s.setSelection);
  const handledSelect = useRef<string | null>(null);
  useEffect(() => {
    if (!data || !select || handledSelect.current === select) return;
    const file = data.videos.find((v) => v.path.toLowerCase() === select);
    if (!file) return;
    handledSelect.current = select;
    const item = fromFile(file);
    // Deferred so it lands after the app clears the selection on navigation.
    const t = setTimeout(() => {
      setSelection([item], item.key);
      document.querySelector(`[data-key="${CSS.escape(item.key)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
    });
    return () => clearTimeout(t);
  }, [data, select, setSelection]);

  const isFavorite = favorites.some((f) => f.path.toLowerCase() === (data?.path ?? path).toLowerCase());

  const toggleFavorite = async () => {
    try {
      if (isFavorite) await api.removeFavorite(data?.path ?? path);
      else await api.addFavorite(data?.path ?? path);
      qc.invalidateQueries({ queryKey: ["favorites"] });
    } catch (e) {
      toastError(e);
    }
  };

  if (!path) return <EmptyState icon={<FolderOpen className="size-10" />} title="Pick a drive or folder in the sidebar" />;
  if (error) return <EmptyState icon={<FolderOpen className="size-10" />} title="Can't open this folder">{String(error)}</EmptyState>;

  const items: CardItem[] = sortVideos(data?.videos.map(fromFile) ?? [], sortKey, sortDir);
  const folders = sortFolders(data?.folders ?? [], sortKey, sortDir);
  const indexing = data?.videos.some((v) => !v.video);

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding so content scrolls cleanly underneath. */}
      <div className="sticky top-0 z-20 -mx-6 mb-5 flex items-center justify-between gap-4 border-b border-zinc-800/70 bg-zinc-950/90 px-6 py-2.5 backdrop-blur">

        <div className="flex min-w-0 items-center gap-2">
          <button
            disabled={!data?.parent}
            onClick={() => data?.parent && navigate(browseUrl(data.parent))}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100 disabled:opacity-30"
            title="Up one level"
          >
            <ArrowUp className="size-4" />
          </button>
          <Breadcrumbs path={data?.path ?? path} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {indexing && (
            <span className="mr-2 flex items-center gap-1.5 text-xs text-zinc-500">
              <Loader2 className="size-3.5 animate-spin" /> Indexing…
            </span>
          )}
          <Button variant="ghost" onClick={toggleFavorite} title={isFavorite ? "Remove from favorites" : "Add to favorites"}>
            <Star className={clsx("size-4", isFavorite && "fill-amber-400 text-amber-400")} />
          </Button>
          <Button
            variant="ghost"
            disabled={!data?.folders.length}
            title="Index every video in all subfolders in the background, so search and labels cover them"
            onClick={() =>
              api.scanFolder(data?.path ?? path).then(() => useUi.getState().toast("Scanning subfolders in the background…"), toastError)
            }
          >
            <ScanSearch className="size-4" /> Scan
          </Button>
          <Button variant="ghost" onClick={() => setTagFolder(true)} disabled={!items.length && !data?.folders.length}>
            <Tags className="size-4" /> Tag folder
          </Button>
          <SortMenu />
          <div className="ml-1 flex rounded-md bg-zinc-900 p-0.5">
            {(["grid", "list"] as const).map((m) => (
              <button
                key={m}
                onClick={() => setViewMode(m)}
                className={clsx("rounded p-1.5", viewMode === m ? "bg-zinc-700 text-zinc-100" : "text-zinc-500 hover:text-zinc-200")}
                title={m === "grid" ? "Grid view" : "List view"}
              >
                {m === "grid" ? <LayoutGrid className="size-4" /> : <List className="size-4" />}
              </button>
            ))}
          </div>
        </div>
      </div>

      {isLoading && <div className="py-20 text-center text-sm text-zinc-500">Loading…</div>}

      {data && data.folders.length > 0 && (
        <section className="mb-7">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">Folders</h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
            {folders.map((f) => (
              <button
                key={f.path}
                onDoubleClick={() => navigate(browseUrl(f.path))}
                onClick={() => navigate(browseUrl(f.path))}
                className="flex items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2.5 text-left text-sm text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800/60"
                title={f.path}
              >
                <Folder className="size-5 shrink-0 fill-amber-400/20 text-amber-400/80" />
                <span className="truncate">{f.name}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      {data && items.length > 0 && (
        <section className="mb-7">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Videos <span className="text-zinc-600">· {items.length}</span>
          </h2>
          <VideoGrid items={items} />
        </section>
      )}

      {data && data.subtitles.length > 0 && (
        <section>
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Subtitles <span className="text-zinc-600">· {data.subtitles.length}</span>
          </h2>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-2">
            {data.subtitles.map((s) => (
              <div
                key={s.path}
                onMouseDown={dragOutHandler([s.path], s.name)}
                className="flex cursor-grab items-center gap-2.5 rounded-lg border border-zinc-800/80 bg-zinc-900/50 px-3 py-2.5 text-sm text-zinc-300 hover:border-zinc-700 hover:bg-zinc-800/60 active:cursor-grabbing"
                title={`${s.path}\nDrag to a player to load it`}
              >
                <Captions className="size-5 shrink-0 text-sky-400/80" />
                <span className="truncate">{s.name}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {data && !data.folders.length && !items.length && !data.subtitles.length && (
        <EmptyState icon={<FolderOpen className="size-10" />} title="No videos or folders here" />
      )}

      {tagFolder && <TagFolderDialog folder={data?.path ?? path} onClose={() => setTagFolder(false)} />}
    </div>
  );
}
