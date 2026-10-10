import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History, Trash2, X } from "lucide-react";
import { useState } from "react";
import { api } from "../api";
import type { LibraryVideo } from "../api/types";
import { Button, ConfirmDialog, EmptyState, PageHeader } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { fromLibrary } from "../lib/format";
import { toastError } from "../store";

function groupByDay(videos: LibraryVideo[]) {
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  const t = startOfToday.getTime();
  const day = 86_400_000;
  const groups: [string, LibraryVideo[]][] = [
    ["Today", []],
    ["Yesterday", []],
    ["This week", []],
    ["Earlier", []],
  ];
  for (const v of videos) {
    const at = v.lastWatchedAt ? new Date(v.lastWatchedAt).getTime() : 0;
    const idx = at >= t ? 0 : at >= t - day ? 1 : at >= t - 7 * day ? 2 : 3;
    groups[idx][1].push(v);
  }
  return groups.filter(([, vs]) => vs.length);
}

export function Home() {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({ queryKey: ["home"], queryFn: api.getHome });
  const [confirmClear, setConfirmClear] = useState(false);

  const removeMenu = (videoId: number | null) => [
    {
      label: "Remove from history",
      icon: <X className="size-3.5" />,
      onClick: async () => {
        if (videoId == null) return;
        try {
          await api.removeFromHistory(videoId);
          qc.invalidateQueries();
        } catch (e) {
          toastError(e);
        }
      },
    },
  ];

  if (isLoading) return null;
  const hasHistory = !!data?.recent.length;

  return (
    <div>
      <PageHeader
        title="Home"
        subtitle={hasHistory ? "Pick up where you left off" : undefined}
        actions={
          hasHistory && (
            <Button variant="ghost" onClick={() => setConfirmClear(true)}>
              <Trash2 className="size-4" /> Clear history
            </Button>
          )
        }
      />

      {!hasHistory && (
        <EmptyState icon={<History className="size-10" />} title="Nothing watched yet">
          Browse a drive in the sidebar and double-click a video to play it. Your watch history and progress will show up here.
        </EmptyState>
      )}

      {!!data?.continueWatching.length && (
        <section className="mb-8">
          <h2 className="mb-3 text-sm font-semibold text-zinc-300">Continue watching</h2>
          <VideoGrid layout="row" items={data.continueWatching.map(fromLibrary)} extraMenu={(i) => removeMenu(i.videoId)} />
        </section>
      )}

      {data &&
        groupByDay(data.recent).map(([label, videos]) => (
          <section key={label} className="mb-8">
            <h2 className="mb-3 text-sm font-semibold text-zinc-300">
              {label} <span className="font-normal text-zinc-600">· {videos.length}</span>
            </h2>
            <VideoGrid items={videos.map(fromLibrary)} extraMenu={(i) => removeMenu(i.videoId)} />
          </section>
        ))}

      {confirmClear && (
        <ConfirmDialog
          title="Clear watch history?"
          message="This removes all history and resume positions. Tags and watched marks are kept."
          confirmLabel="Clear history"
          danger
          onConfirm={() => api.clearHistory().then(() => qc.invalidateQueries(), toastError)}
          onClose={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}
