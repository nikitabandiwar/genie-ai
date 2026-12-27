import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const api = process.env.API_ORIGIN ?? "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": { target: api },
      "/mcp": { target: api },
      "/oauth": { target: api },
      "/.well-known": { target: api },
      "/healthz": { target: api },
    },
  },
  build: { sourcemap: true, target: "es2022" },
});
