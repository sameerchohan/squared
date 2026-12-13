import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  test: {
    // .tsx alongside .ts: component tests (Dialog) render real JSX, which a
    // .ts file can't contain.
    include: ["src/**/*.test.{ts,tsx}", "scripts/**/*.test.ts"],
    // Database tests have their own config (vitest.db.config.ts) and need a
    // real Postgres; `npm run test:db` runs them.
    exclude: ["**/node_modules/**", "**/*.db.test.ts"],
    environment: "node",
    passWithNoTests: true,
  },
});
