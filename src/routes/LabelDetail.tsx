import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Search, Tags, X } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import { SortMenu } from "../components/SortMenu";
import { TagChip } from "../components/TagPicker";
import { Button, EmptyState, PageHeader } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { fromLibrary } from "../lib/format";
import { sortVideos } from "../lib/sort";
import { toastError, useUi } from "../store";
import { useQueryClient } from "@tanstack/react-query";

const quote = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

export function LabelDetail() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const { data: videos = [], isLoading } = useQuery({ queryKey: ["label", id], queryFn: () => api.videosByTag(id) });
  const tag = tags.find((t) => t.id === id);
  const sort = useUi((s) => s.sorts.label);

  if (!tag && !isLoading && tags.length) {
    return <EmptyState icon={<Tags className="size-10" />} title="This label no longer exists" />;
  }

  const offline = videos.filter((v) => !v.online).length;

  return (
    <div>
      <Link to="/labels" className="mb-3 inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-zinc-200">
        <ArrowLeft className="size-4" /> Labels
      </Link>
      <PageHeader
        title={tag ? <TagChip tag={tag} /> : "…"}
        subtitle={`${videos.length} video${videos.length === 1 ? "" : "s"}${offline ? ` · ${offline} offline` : ""}`}
        actions={
          tag && (
            <>
              <SortMenu scope="label" />
              <Button variant="ghost" onClick={() => navigate(`/search?q=${encodeURIComponent(`tag:${quote(tag.name)} `)}`)}>
                <Search className="size-4" /> Refine in search
              </Button>
            </>
          )
        }
      />
      {!isLoading && !videos.length && (
        <EmptyState icon={<Tags className="size-10" />} title="No videos with this label yet" />
      )}
      <VideoGrid
        items={sortVideos(videos.map(fromLibrary), sort.key, sort.dir)}
        showDrive
        extraMenu={(item) => [
          {
            label: `Remove "${tag?.name}" label`,
            icon: <X className="size-3.5" />,
            onClick: () =>
              item.videoId != null && api.removeTags([item.videoId], [id]).then(() => qc.invalidateQueries(), toastError),
          },
        ]}
      />
    </div>
  );
}
