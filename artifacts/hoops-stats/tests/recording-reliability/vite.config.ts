import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

const app = path.resolve(import.meta.dirname, "../..");
export default defineConfig({
  root: app,
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: [
      { find: /^@clerk\/react(?:\/internal)?$/, replacement: path.join(import.meta.dirname, "clerk.tsx") },
      { find: "@", replacement: path.join(app, "src") },
    ],
    dedupe: ["react", "react-dom"],
  },
  server: { host: "127.0.0.1", port: 5199, strictPort: true, hmr: false },
});
