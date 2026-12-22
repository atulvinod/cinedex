import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, GitMerge, MoreHorizontal, Palette, Pencil, Plus, Sparkles, Tags, Trash2 } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api } from "../api";
import type { SmartLabel, TagWithCount } from "../api/types";
import { Skeleton } from "../components/Skeleton";
import { SmartLabelDialog, smartLabelUrl } from "../components/SmartLabelDialog";
import { Button, ConfirmDialog, ContextMenu, EmptyState, Modal, PageHeader, Popover } from "../components/ui";
import { thumbUrl } from "../lib/format";
import { toastError } from "../store";
import { handleCtrlNewTab, middleClickTab, useTabs } from "../tabs";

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
          className="w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-violet-500"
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

function labelCountsText(t: TagWithCount) {
  const parts: string[] = [];
  if (t.count > 0 || t.peopleCount === 0) parts.push(`${t.count.toLocaleString()} video${t.count === 1 ? "" : "s"}`);
  if (t.peopleCount > 0) parts.push(`${t.peopleCount.toLocaleString()} ${t.peopleCount === 1 ? "person" : "people"}`);
  return parts.join(" · ");
}

function MergeDialog({ source, tags, onClose }: { source: TagWithCount; tags: TagWithCount[]; onClose: () => void }) {
  const qc = useQueryClient();
  const [target, setTarget] = useState<number | null>(null);
  return (
    <Modal title={`Merge "${source.name}" into…`} onClose={onClose}>
      <p className="mb-3 text-sm text-zinc-400">
        All {labelCountsText(source)} move to the chosen label, then "{source.name}" is deleted.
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

/** Visual 1–3 thumbnail collage cover strip for a manual label card. */
function LabelCover({ tag }: { tag: TagWithCount }) {
  const thumbs = tag.thumbs ?? [];
  if (!thumbs.length) {
    return (
      <div
        className="relative flex h-24 items-center justify-center overflow-hidden border-b border-zinc-800/70"
        style={{ backgroundImage: `radial-gradient(120% 130% at 20% 0%, ${tag.color}30 0%, transparent 70%)` }}
      >
        <Tags className="size-7 opacity-35 transition-transform duration-300 group-hover:scale-110" style={{ color: tag.color }} strokeWidth={1.5} />
      </div>
    );
  }
  return (
    <div className="relative h-24 overflow-hidden border-b border-zinc-800/70 bg-zinc-950">
      <div
        className={
          thumbs.length === 1
            ? "grid h-full grid-cols-1"
            : thumbs.length === 2
              ? "grid h-full grid-cols-2 gap-0.5"
              : "grid h-full grid-cols-3 gap-0.5"
        }
      >
        {thumbs.slice(0, 3).map((fp) => (
          <img
            key={fp}
            src={thumbUrl(fp)}
            alt=""
            className="size-full object-cover transition-transform duration-300 ease-out group-hover:scale-[1.04]"
            draggable={false}
            loading="lazy"
          />
        ))}
      </div>
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-zinc-950/85 via-zinc-950/20 to-transparent" />
      <div className="pointer-events-none absolute inset-x-0 top-0 h-0.5" style={{ backgroundColor: tag.color }} />
    </div>
  );
}

export function Labels() {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: tags = [], isLoading } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const { data: smart = [] } = useQuery({ queryKey: ["smart-labels"], queryFn: api.listSmartLabels });
  const [menu, setMenu] = useState<{ x: number; y: number; tag: TagWithCount } | null>(null);
  const [smartMenu, setSmartMenu] = useState<{ x: number; y: number; label: SmartLabel } | null>(null);
  const [renamingSmart, setRenamingSmart] = useState<SmartLabel | null>(null);
  const [deletingSmart, setDeletingSmart] = useState<SmartLabel | null>(null);
  const [dialog, setDialog] = useState<
    | { kind: "create" }
    | { kind: "rename" | "delete" | "merge"; tag: TagWithCount }
    | { kind: "color"; tag: TagWithCount; x: number; y: number }
    | null
  >(null);

  const refresh = () => qc.invalidateQueries();
  const subtitleParts = [
    tags.length ? `${tags.length} label${tags.length === 1 ? "" : "s"}` : null,
    smart.length ? `${smart.length} smart` : null,
  ].filter(Boolean);

  return (
    <div>
      <PageHeader
        title="Labels"
        subtitle={subtitleParts.length ? subtitleParts.join(" · ") : undefined}
        actions={
          <Button variant="primary" onClick={() => setDialog({ kind: "create" })}>
            <Plus className="size-4" /> New label
          </Button>
        }
      />

      {smart.length > 0 && (
        <section className="mb-8">
          <div className="mb-3 flex items-baseline gap-2">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-subtle">Smart labels</h2>
            <span className="text-xs text-subtle">· saved searches that update automatically</span>
          </div>
          <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-3">
            {smart.map((s) => (
              <div
                key={s.id}
                onClick={(e) => {
                  const url = smartLabelUrl(s);
                  if (handleCtrlNewTab(e, url)) return;
                  navigate(url);
                }}
                {...middleClickTab(smartLabelUrl(s))}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setSmartMenu({ x: e.clientX, y: e.clientY, label: s });
                }}
                style={{ backgroundImage: `radial-gradient(125% 110% at 0% 0%, ${s.color}22 0%, transparent 65%)` }}
                className="surface-card group relative cursor-pointer overflow-hidden rounded-2xl border border-zinc-800/85 bg-zinc-900/55 p-4 transition-all duration-200 hover:-translate-y-0.5 hover:border-zinc-700 hover:bg-zinc-900/90 hover:shadow-lg hover:shadow-black/35"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <Sparkles className="size-4 shrink-0" style={{ color: s.color }} />
                      <span className="truncate font-semibold text-zinc-100 group-hover:text-white">{s.name}</span>
                    </div>
                    <div className="mt-1.5 truncate font-mono text-[11px] text-subtle" title={s.query}>
                      {s.query}
                    </div>
                    <div className="mt-2.5 inline-flex items-center rounded-full border border-zinc-800/90 bg-zinc-950/50 px-2 py-0.5 text-xs tabular-nums text-zinc-400">
                      {s.count.toLocaleString()} video{s.count === 1 ? "" : "s"}
                    </div>
                  </div>
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setSmartMenu({ x: e.clientX, y: e.clientY, label: s });
                    }}
                    className="rounded-lg p-1 text-subtle opacity-0 transition-opacity hover:bg-zinc-800 hover:text-zinc-200 group-hover:opacity-100 group-focus-visible:opacity-100 group-has-[:focus-visible]:opacity-100"
                  >
                    <MoreHorizontal className="size-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {!isLoading && !tags.length && !smart.length && (
        <EmptyState icon={<Tags className="size-10" />} title="No labels yet">
          Create one here, or right-click any video → Edit tags.
        </EmptyState>
      )}

      {(isLoading || tags.length > 0) && (
        <section>
          {smart.length > 0 && (
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-subtle">Manual labels</h2>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(16rem,1fr))] gap-4">
            {isLoading &&
              Array.from({ length: 8 }, (_, i) => (
                <div key={i} className="overflow-hidden rounded-2xl border border-zinc-800/80 bg-zinc-900/50">
                  <Skeleton className="h-24 w-full rounded-none" />
                  <div className="p-3.5">
                    <Skeleton className="h-4 w-28" />
                    <Skeleton className="mt-2 h-4 w-16 rounded-full" />
                  </div>
                </div>
              ))}
            {tags.map((t) => (
              <div
                key={t.id}
                onClick={(e) => {
                  const url = `/labels/${t.id}`;
                  if (handleCtrlNewTab(e, url)) return;
                  navigate(url);
                }}
                {...middleClickTab(`/labels/${t.id}`)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setMenu({ x: e.clientX, y: e.clientY, tag: t });
                }}
                className="surface-card group relative cursor-pointer overflow-hidden rounded-2xl border border-zinc-800/85 bg-zinc-900/55 transition-all duration-200 hover:-translate-y-0.5 hover:border-zinc-700 hover:bg-zinc-900/90 hover:shadow-xl hover:shadow-black/40"
              >
                <LabelCover tag={t} />
                <div className="flex items-center justify-between gap-2 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="size-2.5 shrink-0 rounded-full shadow-xs" style={{ backgroundColor: t.color }} />
                      <span className="truncate font-semibold text-zinc-100 group-hover:text-white">{t.name}</span>
                    </div>
                    <div className="mt-1 text-xs tabular-nums text-subtle">
                      {labelCountsText(t)}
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
        </section>
      )}

      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { label: "Open in new tab", icon: <ExternalLink className="size-3.5" />, onClick: () => useTabs.getState().openTab(`/labels/${menu.tag.id}`, { afterActive: true }) },
            { separator: true, label: "" },
            { label: "Rename", icon: <Pencil className="size-3.5" />, onClick: () => setDialog({ kind: "rename", tag: menu.tag }) },
            { label: "Change color", icon: <Palette className="size-3.5" />, onClick: () => setDialog({ kind: "color", tag: menu.tag, x: menu.x, y: menu.y }) },
            { label: "Merge into…", icon: <GitMerge className="size-3.5" />, onClick: () => setDialog({ kind: "merge", tag: menu.tag }), disabled: tags.length < 2 },
            { separator: true, label: "" },
            { label: "Delete", icon: <Trash2 className="size-3.5" />, danger: true, onClick: () => setDialog({ kind: "delete", tag: menu.tag }) },
          ]}
        />
      )}

      {smartMenu && (
        <ContextMenu
          x={smartMenu.x}
          y={smartMenu.y}
          onClose={() => setSmartMenu(null)}
          items={[
            { label: "Open", icon: <Sparkles className="size-3.5" />, onClick: () => navigate(smartLabelUrl(smartMenu.label)) },
            { label: "Open in new tab", icon: <ExternalLink className="size-3.5" />, onClick: () => useTabs.getState().openTab(smartLabelUrl(smartMenu.label), { afterActive: true }) },
            { label: "Rename…", icon: <Pencil className="size-3.5" />, onClick: () => setRenamingSmart(smartMenu.label) },
            { separator: true, label: "" },
            { label: "Delete…", icon: <Trash2 className="size-3.5" />, danger: true, onClick: () => setDeletingSmart(smartMenu.label) },
          ]}
        />
      )}

      {renamingSmart && <SmartLabelDialog existing={renamingSmart} onClose={() => setRenamingSmart(null)} />}
      {deletingSmart && (
        <ConfirmDialog
          title={`Delete "${deletingSmart.name}"?`}
          message="Only the saved search goes; no videos or labels are touched."
          confirmLabel="Delete smart label"
          danger
          onConfirm={() => api.deleteSmartLabel(deletingSmart.id).then(refresh, toastError)}
          onClose={() => setDeletingSmart(null)}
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
          message={`It will be removed from ${labelCountsText(dialog.tag)}. No videos or people are deleted.`}
          confirmLabel="Delete label"
          danger
          onConfirm={() => api.deleteTag(dialog.tag.id).then(refresh, toastError)}
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
