import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  plugins: [react()],
  test: {
    name: "workbench",
    environment: "jsdom",
    globals: true,
    testTimeout: 12_000,
    setupFiles: [fileURLToPath(new URL("./antd-test-setup.ts", import.meta.url))]
  }
});
