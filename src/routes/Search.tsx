import { useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import { ChevronDown, HelpCircle, Pencil, Save, ScanSearch, SearchX, Sparkles, Trash2, Undo2 } from "lucide-react";
import { useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { personName, plainSearchWords, usePeopleMatching } from "../lib/faces";
import { api } from "../api";
import { CardSizeSlider } from "../components/CardSizeSlider";
import { PersonAvatar } from "../components/PersonPicker";
import { VideoGridSkeleton } from "../components/Skeleton";
import { SmartLabelDialog } from "../components/SmartLabelDialog";
import { Button, ConfirmDialog, EmptyState, PageHeader } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { ViewModeToggle } from "../components/ViewModeToggle";
import { fromLibrary } from "../lib/format";
import { toastError, useUi } from "../store";
import { useVisualFeature } from "../lib/visual";

const quote = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

/** Split into tokens, keeping quoted values together (mirrors the backend tokenizer). */
function tokens(q: string): string[] {
  return q.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
}

/** Chip rows; within a row, picking one chip replaces the others. */
const FILTER_ROWS: { label: string; chips: [token: string, text: string][] }[] = [
  { label: "Status", chips: [["is:unwatched", "Unwatched"], ["is:watched", "Watched"]] },
  { label: "Added", chips: [["added:24h", "Today"], ["added:7d", "This week"], ["added:30d", "This month"]] },
  { label: "Quality", chips: [["res:4k", "4K"], ["res:1440p", "1440p"], ["res:1080p", "1080p"], ["res:720p", "720p"], ["res:sd", "SD"]] },
  { label: "Length", chips: [["len:<10m", "Under 10 min"], ["len:>30m", "Over 30 min"], ["len:>1h", "Over 1 hour"]] },
];

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      onClick={onClick}
      className={clsx(
        "rounded-full border px-2.5 py-0.5 text-xs font-medium transition-all duration-150",
        active
          ? "border-violet-500 bg-violet-600 text-white shadow-sm shadow-violet-950/50"
          : "border-zinc-700/80 bg-zinc-900/50 text-zinc-400 hover:border-zinc-600 hover:text-zinc-200",
      )}
    >
      {children}
    </button>
  );
}

export function SearchPage() {
  const visualOn = useVisualFeature();
  const viewMode = useUi((s) => s.viewMode);
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const smartId = Number(params.get("smart")) || null;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const { data: drives = [] } = useQuery({ queryKey: ["drives"], queryFn: api.listDrives });
  const { data: smartLabels = [] } = useQuery({ queryKey: ["smart-labels"], queryFn: api.listSmartLabels });
  const { data: results = [], isLoading, isFetching } = useQuery({ queryKey: ["search", q], queryFn: () => api.search(q) });
  const smart = smartLabels.find((s) => s.id === smartId);
  const [dialog, setDialog] = useState<"save" | "rename" | "delete" | null>(null);
  const [showSyntax, setShowSyntax] = useState(false);

  const toks = tokens(q).map((t) => t.toLowerCase().replace(/"/g, ""));
  // Editing a smart label's search keeps it open, so its changes can be saved.
  const setQuery = (next: string) =>
    navigate(`/search?q=${encodeURIComponent(next.trim())}${smartId ? `&smart=${smartId}` : ""}`, { replace: true });

  // Clicking a tag cycles: off → include → exclude → off.
  const cycleTag = (name: string) => {
    const inc = `tag:${name}`.toLowerCase();
    const exc = `-tag:${name}`.toLowerCase();
    const rest = tokens(q).filter((t) => {
      const l = t.toLowerCase().replace(/"/g, "");
      return l !== inc && l !== exc;
    });
    if (toks.includes(inc)) rest.push(`-tag:${quote(name)}`);
    else if (!toks.includes(exc)) rest.push(`tag:${quote(name)}`);
    setQuery(rest.join(" "));
  };

  /** Turn `token` on (replacing any other token from its row) or off. */
  const toggleInRow = (token: string, row: string[]) => {
    const rest = tokens(q).filter((t) => !row.includes(t.toLowerCase()));
    if (!toks.includes(token)) rest.push(token);
    setQuery(rest.join(" "));
  };

  const driveChips: [string, string][] = drives.map((d) => [`drive:${d.path[0].toLowerCase()}`, `${d.label} (${d.path.slice(0, 2)})`]);
  const rows = [...FILTER_ROWS, ...(driveChips.length > 1 ? [{ label: "Drive", chips: driveChips }] : [])];
  const changed = !!smart && q.trim() !== smart.query.trim();
  // The words that aren't filters, which visual search can look for instead.
  const plainWords = plainSearchWords(q);
  const people = usePeopleMatching(plainWords);
  const count = `${results.length}${results.length === 1000 ? "+" : ""} video${results.length === 1 ? "" : "s"}`;

  return (
    <div>
      <PageHeader
        title={
          smart ? (
            <span className="flex items-center gap-2.5">
              <Sparkles className="size-5" style={{ color: smart.color }} /> {smart.name}
            </span>
          ) : q ? (
            "Search results"
          ) : (
            "All library videos"
          )
        }
        subtitle={`${count}${changed ? " · search changed" : ""}${isFetching ? " · searching…" : ""}`}
        actions={
          smart ? (
            <>
              {changed && (
                <>
                  <Button variant="ghost" onClick={() => setQuery(smart.query)} title="Go back to the saved search">
                    <Undo2 className="size-4" /> Reset
                  </Button>
                  <Button
                    variant="primary"
                    onClick={() =>
                      api.updateSmartLabel(smart.id, { query: q }).then(() => qc.invalidateQueries({ queryKey: ["smart-labels"] }), toastError)
                    }
                  >
                    <Save className="size-4" /> Save changes
                  </Button>
                </>
              )}
              <Button variant="ghost" onClick={() => setDialog("rename")}>
                <Pencil className="size-4" /> Rename
              </Button>
              <Button variant="ghost" onClick={() => setDialog("delete")}>
                <Trash2 className="size-4" /> Delete
              </Button>
            </>
          ) : (
            q.trim() && (
              <Button variant="primary" onClick={() => setDialog("save")}>
                <Sparkles className="size-4" /> Save as smart label
              </Button>
            )
          )
        }
      />

      <div className="surface-card mb-6 space-y-2.5 rounded-2xl border border-zinc-800/80 bg-zinc-900/50 p-3.5">
        {rows.map((row) => {
          const rowTokens = row.chips.map(([t]) => t);
          return (
            <div key={row.label} className="flex flex-wrap items-center gap-1.5">
              <span className="mr-1 w-14 text-xs font-medium text-subtle">{row.label}</span>
              {row.chips.map(([token, text]) => (
                <Chip key={token} active={toks.includes(token)} onClick={() => toggleInRow(token, rowTokens)}>
                  {text}
                </Chip>
              ))}
              {row.label === "Status" && (
                <Chip active={toks.includes("is:untagged")} onClick={() => toggleInRow("is:untagged", ["is:untagged"])}>
                  Unlabelled
                </Chip>
              )}
              {row.label === "Status" && (
                <button
                  type="button"
                  onClick={() => setShowSyntax((s) => !s)}
                  aria-expanded={showSyntax}
                  className="ml-auto inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-xs text-subtle transition-colors hover:bg-zinc-800/80 hover:text-zinc-200"
                >
                  <HelpCircle className="size-3.5" />
                  Syntax
                  <ChevronDown className={clsx("size-3 transition-transform", showSyntax && "rotate-180")} />
                </button>
              )}
            </div>
          );
        })}
        {tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 w-14 text-xs font-medium text-subtle">Labels</span>
            {tags.map((t) => {
              const inc = toks.includes(`tag:${t.name}`.toLowerCase());
              const exc = toks.includes(`-tag:${t.name}`.toLowerCase());
              return (
                <button
                  key={t.id}
                  onClick={() => cycleTag(t.name)}
                  title="Click: include → exclude → off"
                  className={clsx("rounded-full border px-2.5 py-0.5 text-xs font-medium transition-all", exc && "line-through opacity-70")}
                  style={
                    inc
                      ? { backgroundColor: t.color, borderColor: t.color, color: "white" }
                      : exc
                        ? { borderColor: "#ef4444", color: "#fca5a5" }
                        : { borderColor: `${t.color}55`, backgroundColor: `${t.color}12`, color: t.color }
                  }
                >
                  {t.name}
                </button>
              );
            })}
          </div>
        )}
        {showSyntax && (
          <div className="border-t border-zinc-800/80 pt-2.5 text-xs leading-relaxed text-subtle">
            Syntax: <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">tag:a tag:b</code> both ·{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">tag:a|b</code> either ·{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">-tag:x</code> exclude ·{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">is:untagged</code> ·{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">added:7d</code> ·{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">res:4k|1080p</code> ·{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">len:&gt;30m</code> ·{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">drive:F</code> · put{" "}
            <code className="rounded bg-zinc-800/80 px-1 py-0.5 text-zinc-300">-</code> before any filter to exclude it · plain words match
            file names. Only videos Cinedex has seen (browsed, scanned or played) are searchable.
          </div>
        )}
      </div>

      {people.length > 0 && (
        <section className="mb-6">
          <h2 className="mb-2 text-xs font-semibold uppercase tracking-wider text-subtle">People</h2>
          <div className="flex flex-wrap gap-2">
            {people.map((p) => (
              <Link
                key={p.id}
                to={`/people/${p.id}`}
                className="flex items-center gap-3 rounded-full border border-zinc-800 bg-zinc-900/60 py-1 pl-1 pr-4 hover:border-violet-500/60 hover:bg-zinc-800"
              >
                <PersonAvatar face={p.cover} name={p.name} className="size-10 text-xs" />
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
      {plainWords && visualOn && (
        <button
          onClick={() => navigate(`/visual?q=${encodeURIComponent(plainWords)}`)}
          className="mb-4 flex items-center gap-2 text-[13px] text-violet-300 hover:text-violet-200"
        >
          <ScanSearch className="size-4" /> Search for “{plainWords}” by what's on screen instead
        </button>
      )}
      {!isFetching && !results.length && <EmptyState icon={<SearchX className="size-10" />} title="No matching videos" />}
      {results.length > 0 && (
        <div className="mb-3 flex items-center justify-end gap-1">
          {viewMode === "grid" && <CardSizeSlider />}
          <ViewModeToggle />
        </div>
      )}
      {isLoading ? <VideoGridSkeleton /> : <VideoGrid items={results.map(fromLibrary)} />}

      {dialog === "save" && <SmartLabelDialog query={q} onClose={() => setDialog(null)} />}
      {dialog === "rename" && smart && <SmartLabelDialog existing={smart} onClose={() => setDialog(null)} />}
      {dialog === "delete" && smart && (
        <ConfirmDialog
          title={`Delete "${smart.name}"?`}
          message="Only the saved search goes; no videos or labels are touched."
          confirmLabel="Delete smart label"
          danger
          onConfirm={() =>
            api.deleteSmartLabel(smart.id).then(() => {
              qc.invalidateQueries({ queryKey: ["smart-labels"] });
              navigate(`/search?q=${encodeURIComponent(q)}`, { replace: true });
            }, toastError)
          }
          onClose={() => setDialog(null)}
        />
      )}
    </div>
  );
}
