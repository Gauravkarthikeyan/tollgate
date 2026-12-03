import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The frontend lives in web/; in dev, API and capture calls go to the server on 8787.
export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss()],
  server: {
    proxy: { "/api": "http://localhost:8788", "/openai": "http://localhost:8788", "/anthropic": "http://localhost:8788" },
  },
  build: { outDir: "dist", emptyOutDir: true },
});
