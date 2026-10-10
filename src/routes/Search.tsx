import { useQuery } from "@tanstack/react-query";
import clsx from "clsx";
import { SearchX } from "lucide-react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { EmptyState, PageHeader } from "../components/ui";
import { VideoGrid } from "../components/VideoGrid";
import { fromLibrary } from "../lib/format";

const quote = (name: string) => (/\s/.test(name) ? `"${name}"` : name);

/** Split into tokens, keeping quoted values together (mirrors the backend tokenizer). */
function tokens(q: string): string[] {
  return q.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
}

export function SearchPage() {
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const navigate = useNavigate();
  const { data: tags = [] } = useQuery({ queryKey: ["tags"], queryFn: api.listTags });
  const { data: results = [], isFetching } = useQuery({ queryKey: ["search", q], queryFn: () => api.search(q) });

  const toks = tokens(q).map((t) => t.toLowerCase().replace(/"/g, ""));
  const setQuery = (next: string) => navigate(`/search?q=${encodeURIComponent(next.trim())}`, { replace: true });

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

  const toggleToken = (tok: string, opposite: string) => {
    const rest = tokens(q).filter((t) => t.toLowerCase() !== tok && t.toLowerCase() !== opposite);
    if (!toks.includes(tok)) rest.push(tok);
    setQuery(rest.join(" "));
  };

  return (
    <div>
      <PageHeader
        title={q ? "Search results" : "All library videos"}
        subtitle={`${results.length}${results.length === 1000 ? "+" : ""} video${results.length === 1 ? "" : "s"}${isFetching ? " · searching…" : ""}`}
      />

      <div className="mb-6 rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3">
        <div className="mb-2 flex items-center gap-2">
          <span className="text-xs font-medium text-zinc-500">Status</span>
          {[
            ["is:unwatched", "is:watched", "Unwatched"],
            ["is:watched", "is:unwatched", "Watched"],
            ["is:untagged", "", "Untagged"],
          ].map(([tok, opp, label]) => (
            <button
              key={tok}
              onClick={() => toggleToken(tok, opp)}
              className={clsx(
                "rounded-full border px-2.5 py-0.5 text-xs",
                toks.includes(tok) ? "border-violet-500 bg-violet-600 text-white" : "border-zinc-700 text-zinc-400 hover:text-zinc-200",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {tags.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="mr-1 text-xs font-medium text-zinc-500">Labels</span>
            {tags.map((t) => {
              const inc = toks.includes(`tag:${t.name}`.toLowerCase());
              const exc = toks.includes(`-tag:${t.name}`.toLowerCase());
              return (
                <button
                  key={t.id}
                  onClick={() => cycleTag(t.name)}
                  title="Click: include → exclude → off"
                  className={clsx("rounded-full border px-2.5 py-0.5 text-xs", exc && "line-through opacity-70")}
                  style={
                    inc
                      ? { backgroundColor: t.color, borderColor: t.color, color: "white" }
                      : exc
                        ? { borderColor: "#ef4444", color: "#fca5a5" }
                        : { borderColor: `${t.color}55`, color: t.color }
                  }
                >
                  {t.name}
                </button>
              );
            })}
          </div>
        )}
        <div className="mt-3 text-[11px] text-zinc-600">
          Syntax: <code>tag:a tag:b</code> both · <code>tag:a|b</code> either · <code>-tag:x</code> exclude ·{" "}
          <code>tag:"sci fi"</code> · <code>is:watched</code> · plain words match file names. Only videos you've browsed or played are
          searchable.
        </div>
      </div>

      {!isFetching && !results.length && <EmptyState icon={<SearchX className="size-10" />} title="No matching videos" />}
      <VideoGrid items={results.map(fromLibrary)} />
    </div>
  );
}
