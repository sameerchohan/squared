import { defineConfig } from "vitest/config";
import path from "node:path";

// Tests that need a real Postgres: database constraints, concurrency, and
// route handlers end to end. Run with TEST_DATABASE_URL pointing at a
// throwaway database (CI's service container, or local docker-compose); the
// setup file refuses anything that might be production, because these tests
// wipe every table between cases.
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    include: ["src/**/*.db.test.ts"],
    environment: "node",
    setupFiles: ["src/test/db-setup.ts"],
    // One database, so one file at a time: tests truncate tables.
    fileParallelism: false,
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
