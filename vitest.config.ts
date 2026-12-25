import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "platform",
          exclude: ["**/node_modules/**", "**/dist/**", "**/.specpilot/**", "**/workbench-v2/**"],
          environment: "jsdom",
          globals: true,
          setupFiles: ["./src/test/setup.ts"]
        }
      },
      "./workbench-v2/vitest.config.ts"
    ]
  }
});
