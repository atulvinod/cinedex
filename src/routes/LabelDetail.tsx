import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Search, Tags, Users, X } from "lucide-react";
import { Link, parsePath, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { PersonAvatar } from "../components/PersonPicker";
import { Skeleton, VideoGridSkeleton } from "../components/Skeleton";
import { SortMenu } from "../components/SortMenu";
import { Button, EmptyState } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { ViewModeToggle } from "../components/ViewModeToggle";
import { personName } from "../lib/faces";
import { formatTotalDuration, fromLibrary } from "../lib/format";
import { sortVideos } from "../lib/sort";
import { toastError, useUi } from "../store";
import { useTabs } from "../tabs";

const quote = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

export function LabelDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const { data: videos = [], isLoading } = useQuery({ queryKey: ["label", id], queryFn: () => api.videosByTag(id) });
  const { data: people = [] } = useQuery({ queryKey: ["people", "by-tag", id], queryFn: () => api.peopleByTag(id) });
  const tag = tags.find((t) => t.id === id);
  const sort = useUi((s) => s.sorts.label);
  const viewMode = useUi((s) => s.viewMode);

  if (!tag && !isLoading && tags.length) {
    return (
      <div className="pt-5">
        <EmptyState icon={<Tags className="size-10" />} title="This label no longer exists" />
      </div>
    );
  }

  const offline = videos.filter((v) => !v.online).length;
  const watched = videos.filter((v) => v.isWatched).length;
  const totalSeconds = videos.reduce((sum, v) => sum + (v.durationS ?? 0), 0);
  const stats = [
    people.length > 0 && `${people.length} ${people.length === 1 ? "person" : "people"}`,
    `${videos.length} video${videos.length === 1 ? "" : "s"}`,
    totalSeconds > 0 && formatTotalDuration(totalSeconds),
    watched > 0 && `${watched} watched`,
    offline > 0 && `${offline} offline`,
  ].filter(Boolean);

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding like the folder view. */}
      <div
        className="sticky top-0 z-20 -mx-6 mb-5 flex items-center justify-between gap-4 border-b border-zinc-800/70 bg-zinc-950/95 px-6 py-2.5"
        style={tag ? { backgroundImage: `radial-gradient(55% 180% at 0% 50%, ${tag.color}24 0%, transparent 72%)` } : undefined}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            onClick={() => {
              const { tabs, activeId } = useTabs.getState();
              const tab = tabs.find((t) => t.id === activeId);
              const prev = tab && tab.index > 0 ? tab.entries[tab.index - 1] : null;
              if (prev && parsePath(prev.url).pathname === "/labels") navigate(-1);
              else navigate("/labels");
            }}
            className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
            title="All labels"
          >
            <ArrowLeft className="size-4" />
          </button>
          <span className="h-7 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: tag?.color ?? "#52525b" }} />
          <div className="min-w-0">
            <h1 className="truncate text-lg font-semibold leading-tight text-zinc-50">
              {tag ? tag.name : <Skeleton className="my-0.5 h-5 w-32" />}
            </h1>
            <div className="truncate text-[13px] text-zinc-400">
              {isLoading ? <Skeleton className="mt-1 h-3 w-24" /> : stats.join(" · ")}
            </div>
          </div>
        </div>
        {tag && (
          <div className="flex shrink-0 items-center gap-1">
            <Button
              variant="ghost"
              onClick={() => navigate(`/search?q=${encodeURIComponent(`tag:${quote(tag.name)} `)}`)}
              title="Open this label in search to combine it with other filters"
            >
              <Search className="size-4" /> Refine
            </Button>
            <SortMenu scope="label" />
            {viewMode === "grid" && <CardSizeSlider />}
            <ViewModeToggle />
          </div>
        )}
      </div>

      {people.length > 0 && (
        <section className="mb-7">
          <div className="mb-3 flex items-center justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <h2 className="text-[15px] font-semibold text-zinc-50">People</h2>
              <span className="text-xs text-subtle">{people.length}</span>
            </div>
            <Link
              to={`/people?label=${id}`}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-violet-300 hover:text-violet-200"
            >
              <Users className="size-3.5" /> Filter in People
            </Link>
          </div>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => (
              <Link
                key={p.id}
                to={`/people/${p.id}`}
                className="flex items-center gap-2.5 rounded-full border border-zinc-800 bg-zinc-900/60 py-1 pl-1 pr-3.5 transition-colors hover:border-violet-500/60 hover:bg-zinc-800"
              >
                <PersonAvatar face={p.cover} name={p.name} className="size-9 shrink-0 text-xs" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium text-zinc-100">{personName(p)}</span>
                  <span className="block text-xs text-subtle">
                    {p.videos} video{p.videos === 1 ? "" : "s"}
                  </span>
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}

      {isLoading ? (
        <VideoGridSkeleton />
      ) : !videos.length ? (
        !people.length && <EmptyState icon={<Tags className="size-10" />} title="No videos or people with this label yet" />
      ) : (
        <VideoGrid
          items={sortVideos(videos.map(fromLibrary), sort.key, sort.dir)}
          showLocation
          hideTagId={id}
          extraMenu={(item) => [
            {
              label: `Remove "${tag?.name}" label`,
              icon: <X className="size-3.5" />,
              onClick: () =>
                item.videoId != null && api.removeTags([item.videoId], [id]).then(() => qc.invalidateQueries(), toastError),
            },
          ]}
        />
      )}
    </div>
  );
}
