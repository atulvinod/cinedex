import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes("node_modules")) return;
          if (id.includes("lucide-react")) return "icons";
          if (id.includes("@tauri-apps")) return "tauri";
          if (id.includes("@tanstack") || id.includes("zustand")) return "state-vendor";
          if (id.includes("react-dom") || id.includes("react-router") || id.includes("/react/") || id.includes("\\react\\") || id.includes("scheduler")) {
            return "react-vendor";
          }
        },
      },
    },
  },
});
