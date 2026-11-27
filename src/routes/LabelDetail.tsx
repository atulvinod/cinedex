import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Search, Tags, X } from "lucide-react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { Skeleton, VideoGridSkeleton } from "../components/Skeleton";
import { SortMenu } from "../components/SortMenu";
import { Button, EmptyState } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { ViewModeToggle } from "../components/ViewModeToggle";
import { formatTotalDuration, fromLibrary } from "../lib/format";
import { sortVideos } from "../lib/sort";
import { toastError, useUi } from "../store";

const quote = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

export function LabelDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const { data: videos = [], isLoading } = useQuery({ queryKey: ["label", id], queryFn: () => api.videosByTag(id) });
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
    `${videos.length} video${videos.length === 1 ? "" : "s"}`,
    totalSeconds > 0 && formatTotalDuration(totalSeconds),
    watched > 0 && `${watched} watched`,
    offline > 0 && `${offline} offline`,
  ].filter(Boolean);

  return (
    <div>
      {/* Sticky toolbar, flush with the top; spans <main>'s side padding like the folder view. */}
      <div
        className="sticky top-0 z-20 -mx-6 mb-5 flex items-center justify-between gap-4 border-b border-zinc-800/70 bg-zinc-950/90 px-6 py-2.5 backdrop-blur-md"
        style={tag ? { backgroundImage: `radial-gradient(55% 180% at 0% 50%, ${tag.color}24 0%, transparent 72%)` } : undefined}
      >
        <div className="flex min-w-0 items-center gap-3">
          <button
            onClick={() => navigate("/labels")}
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

      {isLoading ? (
        <VideoGridSkeleton />
      ) : !videos.length ? (
        <EmptyState icon={<Tags className="size-10" />} title="No videos with this label yet" />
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
