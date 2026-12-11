import path from "node:path";
import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./tests/setupGlobals.ts", "./tests/setupTests.ts"],
    globals: true,
    // Worktrees checked out under .worktrees/ have their own tests and
    // node_modules; running them from the main checkout mixes React copies.
    exclude: [...configDefaults.exclude, ".worktrees/**"],
    coverage: {
      reporter: ["text", "lcov"],
    },
  },
});
