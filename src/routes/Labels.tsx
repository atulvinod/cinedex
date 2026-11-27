import { useQuery, useQueryClient } from "@tanstack/react-query";
import { GitMerge, MoreHorizontal, Palette, Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import type { TagWithCount } from "../api/types";
import { Skeleton } from "../components/Skeleton";
import { Button, ConfirmDialog, ContextMenu, EmptyState, Modal, PageHeader, Popover } from "../components/ui";
import { toastError } from "../store";

export const TAG_COLORS = ["#ef4444", "#f97316", "#eab308", "#22c55e", "#14b8a6", "#3b82f6", "#8b5cf6", "#ec4899", "#a1a1aa"];

function NameDialog({ title, initial = "", onSubmit, onClose }: { title: string; initial?: string; onSubmit: (name: string) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState(initial);
  return (
    <Modal title={title} onClose={onClose}>
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          if (!name.trim()) return;
          try {
            await onSubmit(name.trim());
            onClose();
          } catch (err) {
            toastError(err);
          }
        }}
      >
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="w-full rounded-md border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-violet-500"
          placeholder="Label name"
        />
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!name.trim()}>
            Save
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function MergeDialog({ source, tags, onClose }: { source: TagWithCount; tags: TagWithCount[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<number | null>(null);
  return (
    <Modal title={`Merge "${source.name}" into…`} onClose={onClose}>
      <p className="mb-3 text-sm text-zinc-400">
        All {source.count} videos move to the chosen label, then "{source.name}" is deleted.
      </p>
      <div className="flex max-h-60 flex-wrap gap-1.5 overflow-y-auto">
        {tags
          .filter((t) => t.id !== source.id)
          .map((t) => (
            <button
              key={t.id}
              onClick={() => setTarget(t.id)}
              className="rounded-full border px-2.5 py-0.5 text-xs"
              style={target === t.id ? { backgroundColor: t.color, borderColor: t.color, color: "white" } : { borderColor: `${t.color}66`, color: t.color }}
            >
              {t.name}
            </button>
          ))}
      </div>
      <div className="mt-5 flex justify-end gap-2">
        <Button variant="ghost" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          disabled={target == null}
          onClick={async () => {
            try {
              await api.mergeTags(source.id, target!);
              qc.invalidateQueries();
              onClose();
            } catch (e) {
              toastError(e);
            }
          }}
        >
          Merge
        </Button>
      </div>
    </Modal>
  );
}

export function ColorPicker({ x, y, onPick, onClose }: { x: number; y: number; onPick: (c: string) => void; onClose: () => void }) {
  return (
    <Popover x={x} y={y} onClose={onClose} className="grid grid-cols-5 gap-2 p-3">
      {TAG_COLORS.map((c) => (
        <button
          key={c}
          onClick={() => {
            onPick(c);
            onClose();
          }}
          className="size-6 rounded-full ring-offset-2 ring-offset-zinc-900 hover:ring-2 hover:ring-zinc-400"
          style={{ backgroundColor: c }}
        />
      ))}
    </Popover>
  );
}

export function Labels() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: tags = [], isLoading } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const [menu, setMenu] = useState<{ x: number; y: number; tag: TagWithCount } | null>(null);
  const [dialog, setDialog] = useState<
    | { kind: "create" }
    | { kind: "rename" | "delete" | "merge"; tag: TagWithCount }
    | { kind: "color"; tag: TagWithCount; x: number; y: number }
    | null
  >(null);

  const refresh = () => qc.invalidateQueries();

  return (
    <div>
      <PageHeader
        title="Labels"
        subtitle={tags.length ? `${tags.length} label${tags.length === 1 ? "" : "s"}` : undefined}
        actions={
          <Button variant="primary" onClick={() => setDialog({ kind: "create" })}>
            <Plus className="size-4" /> New label
          </Button>
        }
      />

      {!isLoading && !tags.length && (
        <EmptyState icon={<Tags className="size-10" />} title="No labels yet">
          Create one here, or right-click any video → Edit tags.
        </EmptyState>
      )}

      <div className="grid grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-3">
        {isLoading &&
          Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="relative overflow-hidden rounded-xl border border-zinc-800/80 bg-zinc-900/50 p-4">
              <div className="shimmer absolute inset-y-0 left-0 w-1" />
              <Skeleton className="h-4 w-28" />
              <Skeleton className="mt-2 h-3.5 w-16" />
            </div>
          ))}
        {tags.map((t) => (
          <div
            key={t.id}
            onClick={() => navigate(`/labels/${t.id}`)}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, tag: t });
            }}
            style={{ backgroundImage: `radial-gradient(125% 110% at 0% 0%, ${t.color}24 0%, transparent 65%)` }}
            className="surface-card group relative cursor-pointer overflow-hidden rounded-2xl border border-zinc-800/85 bg-zinc-900/55 p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-zinc-700 hover:bg-zinc-900/85 hover:shadow-lg hover:shadow-black/35"
          >
            <div className="absolute inset-y-0 left-0 w-1 transition-all duration-200 group-hover:w-1.5" style={{ backgroundColor: t.color }} />
            <div className="flex items-start justify-between gap-2 pl-1">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="size-2.5 shrink-0 rounded-full shadow-xs" style={{ backgroundColor: t.color }} />
                  <span className="truncate font-semibold text-zinc-100 group-hover:text-white">{t.name}</span>
                </div>
                <div className="mt-2 inline-flex items-center rounded-full border border-zinc-800/90 bg-zinc-950/50 px-2 py-0.5 text-xs tabular-nums text-zinc-400">
                  {t.count} video{t.count === 1 ? "" : "s"}
                </div>
              </div>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setMenu({ x: e.clientX, y: e.clientY, tag: t });
                }}
                className="rounded-lg p-1 text-subtle opacity-0 transition-opacity hover:bg-zinc-800 hover:text-zinc-200 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100"
              >
                <MoreHorizontal className="size-4" />
              </button>
            </div>
          </div>
        ))}
      </div>

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Rename", icon: <Pencil className="size-3.5" />, onClick: () => setDialog({ kind: "rename", tag: menu.tag }) },
            { label: "Change color", icon: <Palette className="size-3.5" />, onClick: () => setDialog({ kind: "color", tag: menu.tag, x: menu.x, y: menu.y }) },
            { label: "Merge into…", icon: <GitMerge className="size-3.5" />, onClick: () => setDialog({ kind: "merge", tag: menu.tag }), disabled: tags.length < 2 },
            { separator: true, label: "" },
            { label: "Delete", icon: <Trash2 className="size-3.5" />, danger: true, onClick: () => setDialog({ kind: "delete", tag: menu.tag }) },
          ]}
        />
      )}

      {dialog?.kind === "create" && (
        <NameDialog title="New label" onClose={() => setDialog(null)} onSubmit={(n) => api.createTag(n).then(refresh)} />
      )}
      {dialog?.kind === "rename" && (
        <NameDialog
          title="Rename label"
          initial={dialog.tag.name}
          onClose={() => setDialog(null)}
          onSubmit={(n) => api.updateTag(dialog.tag.id, { name: n }).then(refresh)}
        />
      )}
      {dialog?.kind === "color" && (
        <ColorPicker
          x={dialog.x}
          y={dialog.y}
          onClose={() => setDialog(null)}
          onPick={(c) => api.updateTag(dialog.tag.id, { color: c }).then(refresh, toastError)}
        />
      )}
      {dialog?.kind === "merge" && <MergeDialog source={dialog.tag} tags={tags} onClose={() => setDialog(null)} />}
      {dialog?.kind === "delete" && (
        <ConfirmDialog
          title={`Delete "${dialog.tag.name}"?`}
          message={`It will be removed from ${dialog.tag.count} video${dialog.tag.count === 1 ? "" : "s"}. The videos themselves aren't touched.`}
          confirmLabel="Delete label"
          danger
          onConfirm={() => api.deleteTag(dialog.tag.id).then(refresh, toastError)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
