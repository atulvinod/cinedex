import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React from "react";
import ReactDOM from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { App } from "./App";
import { TrayPanel } from "./TrayPanel";
import "./index.css";
import { labelIconButtons } from "./lib/a11y";

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: true, retry: false, staleTime: 5_000 } },
});

const isTray = (() => {
  try {
    return getCurrentWindow().label === "tray";
  } catch {
    return false;
  }
})();

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      {/* The same page serves the small panel that opens from the tray icon. */}
      {isTray ? (
        <TrayPanel />
      ) : (
        <HashRouter>
          <App />
        </HashRouter>
      )}
    </QueryClientProvider>
  </React.StrictMode>,
);

labelIconButtons();
