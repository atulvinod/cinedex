import { Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { useBackendEvents } from "./api/events";
import { Sidebar } from "./components/Sidebar";
import { Toasts } from "./components/ui";
import { BulkBar } from "./components/VideoGrid";
import { Browse } from "./routes/Browse";
import { Home } from "./routes/Home";
import { LabelDetail } from "./routes/LabelDetail";
import { Labels } from "./routes/Labels";
import { SearchPage } from "./routes/Search";
import { SettingsPage } from "./routes/Settings";
import { useUi } from "./store";

function SearchBox() {
  const navigate = useNavigate();
  const loc = useLocation();
  const urlQuery = loc.pathname === "/search" ? new URLSearchParams(loc.search).get("q") ?? "" : "";
  const [value, setValue] = useState(urlQuery);
  const ref = useRef<HTMLInputElement>(null);

  useEffect(() => setValue(urlQuery), [urlQuery]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey && e.key === "f") || (e.key === "/" && (e.target as HTMLElement).tagName !== "INPUT")) {
        e.preventDefault();
        ref.current?.focus();
        ref.current?.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <form
      className="relative w-full max-w-xl"
      onSubmit={(e) => {
        e.preventDefault();
        navigate(`/search?q=${encodeURIComponent(value.trim())}`);
      }}
    >
      <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
      <input
        ref={ref}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="Search by name or tag:anime -tag:seen is:unwatched   (Ctrl+F)"
        className="w-full rounded-lg border border-zinc-800 bg-zinc-900 py-2 pl-9 pr-3 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500"
      />
    </form>
  );
}

export function App() {
  useBackendEvents();
  const loc = useLocation();
  const clearSelection = useUi((s) => s.clearSelection);

  useEffect(() => clearSelection(), [loc.pathname, loc.search, clearSelection]);

  return (
    <div className="flex h-full">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center border-b border-zinc-800/80 px-6">
          <SearchBox />
        </header>
        <main className="flex-1 overflow-y-auto px-6 pb-24 pt-5" onClick={clearSelection}>
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/browse" element={<Browse />} />
            <Route path="/labels" element={<Labels />} />
            <Route path="/labels/:id" element={<LabelDetail />} />
            <Route path="/search" element={<SearchPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        </main>
      </div>
      <BulkBar />
      <Toasts />
    </div>
  );
}
