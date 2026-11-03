import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Eye, EyeOff, Loader2, Merge, Pencil, UserMinus, Users } from "lucide-react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { api } from "../api";
import type { CardItem } from "../api/types";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { MergePeopleDialog } from "../components/MergePeopleDialog";
import { Button, EmptyState, Modal } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { faceUrl, fromAppearance, personName } from "../lib/faces";
import { toastError, useUi } from "../store";

function RenameDialog({ id, name, onClose }: { id: number; name: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(name ?? "");
  const save = () =>
    api
      .renamePerson(id, value.trim() || null)
      .then(() => qc.invalidateQueries({ queryKey: ["people"] }))
      .then(onClose, toastError);
  return (
    <Modal title={name ? "Rename" : "Name this person"} onClose={onClose}>
      <input
        autoFocus
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && save()}
        placeholder="Name"
        className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none focus:border-violet-500"
      />
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button variant="primary" onClick={save}>
          Save
        </Button>
      </div>
    </Modal>
  );
}

export function PersonPage() {
  const id = Number(useParams().id);
  const navigate = useNavigate();
  const qc = useQueryClient();
  const clearSelection = useUi((s) => s.clearSelection);
  const { data: person, isLoading } = useQuery({ queryKey: ["people", "one", id], queryFn: () => api.getPerson(id) });
  const { data: appearances = [], isLoading: loadingVideos } = useQuery({
    queryKey: ["people", "appearances", id],
    queryFn: () => api.personAppearances(id),
  });
  const [dialog, setDialog] = useState<"rename" | "merge" | null>(null);
  const items = appearances.map(fromAppearance);
  const appearanceOf = new Map(items.map((item, i) => [item.key, appearances[i].id]));

  const notThem = async (item: CardItem) => {
    const appearance = appearanceOf.get(item.key);
    if (appearance == null) return;
    try {
      await api.splitAppearance(appearance);
      clearSelection();
      await qc.invalidateQueries({ queryKey: ["people"] });
    } catch (e) {
      toastError(e);
    }
  };

  if (!isLoading && !person) {
    return (
      <div className="pt-5">
        <EmptyState icon={<Users className="size-10" />} title="This person isn't here any more">
          They may have been merged into someone else.
        </EmptyState>
      </div>
    );
  }

  return (
    <div>
      <div className="sticky top-0 z-20 -mx-6 mb-5 flex items-center justify-between gap-4 border-b border-zinc-800/70 bg-zinc-950/90 px-6 py-2.5 backdrop-blur">
        <div className="flex min-w-0 items-center gap-3">
          <button onClick={() => navigate("/people")} className="rounded-md p-1.5 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100" title="All people">
            <ArrowLeft className="size-4" />
          </button>
          {person && <img src={faceUrl(person.cover)} className="size-10 shrink-0 rounded-full object-cover ring-2 ring-violet-500/60" draggable={false} />}
          <div className="min-w-0">
            <h1 className="truncate text-base font-semibold leading-tight text-zinc-100">{person ? personName(person) : "…"}</h1>
            <div className="truncate text-xs text-zinc-500">
              {person ? `${person.videos} video${person.videos === 1 ? "" : "s"} · ${person.faces} faces found` : ""}
            </div>
          </div>
        </div>
        {person && (
          <div className="flex shrink-0 items-center gap-1">
            <Button variant="ghost" onClick={() => setDialog("rename")}>
              <Pencil className="size-4" /> {person.name ? "Rename" : "Name"}
            </Button>
            <Button variant="ghost" onClick={() => setDialog("merge")} title="Fold in people who are really this person">
              <Merge className="size-4" /> Merge…
            </Button>
            <Button
              variant="ghost"
              onClick={() =>
                api
                  .hidePerson(id, !person.hidden)
                  .then(() => qc.invalidateQueries({ queryKey: ["people"] }), toastError)
              }
              title={person.hidden ? "Show among people again" : "Keep out of the People page"}
            >
              {person.hidden ? <Eye className="size-4" /> : <EyeOff className="size-4" />} {person.hidden ? "Unhide" : "Hide"}
            </Button>
            <CardSizeSlider />
          </div>
        )}
      </div>

      <p className="mb-4 text-xs text-zinc-500">
        Play starts where they appear. If a video isn't them, right-click it and choose <span className="text-zinc-300">Not this person</span>.
      </p>
      {loadingVideos && (
        <div className="flex flex-col items-center gap-3 py-24 text-sm text-zinc-500">
          <Loader2 className="size-7 animate-spin text-violet-400" />
          Finding {person ? personName(person) : "their"}'s videos…
        </div>
      )}
      <VideoGrid
        layout="grid"
        showLocation
        items={items}
        extraMenu={(item) => [
          { label: "Not this person", icon: <UserMinus className="size-3.5" />, onClick: () => notThem(item) },
        ]}
      />

      {dialog === "rename" && person && <RenameDialog id={id} name={person.name} onClose={() => setDialog(null)} />}
      {dialog === "merge" && person && (
        <MergePeopleDialog
          person={person}
          onClose={() => setDialog(null)}
          // An unnamed person merged with a named one lives on under the named one.
          onMerged={(into) => into !== id && navigate(`/people/${into}`, { replace: true })}
        />
      )}
    </div>
  );
}
