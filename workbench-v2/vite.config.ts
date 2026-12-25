import { defineConfig, type PreviewServer, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const proxy = { "/api": { target: "http://127.0.0.1:4317", changeOrigin: true } };

function restrictIndexAliases(server: ViteDevServer | PreviewServer) {
  server.middlewares.use((request, response, next) => {
    const path = request.url?.split("?")[0];
    if (path === "/index" || path === "/index.html") {
      response.writeHead(404).end();
      return;
    }
    next();
  });
}

export default defineConfig({
  appType: "mpa",
  root: fileURLToPath(new URL(".", import.meta.url)),
  publicDir: fileURLToPath(new URL("../public", import.meta.url)),
  plugins: [react(), {
    name: "workbench-root-entry",
    configureServer: restrictIndexAliases,
    configurePreviewServer: restrictIndexAliases
  }],
  build: {
    outDir: fileURLToPath(new URL("../dist", import.meta.url)),
    emptyOutDir: true
  },
  server: { host: "127.0.0.1", port: 5192, strictPort: true, proxy },
  preview: { host: "127.0.0.1", port: 5192, strictPort: true, proxy }
});
