// Runs before `next build` on Vercel (see vercel.json). Applies pending
// migrations so a deploy can never ship code that reads columns the database
// does not have yet — which is what happened when cash settlements, guests
// and itemised bills went live without 0003–0005.
//
// Which builds migrate, and the guard that keeps dev off the production
// database, are in deploy-target.mjs.
//
// If a migration fails, or the guard refuses, the build fails and the
// previous deployment stays live. Migrations are expected to be additive, so
// the old code keeps working against a schema that is ahead of it while the
// new build rolls out.
import { spawnSync } from "node:child_process";
import { decideMigration } from "./deploy-target.mjs";

const decision = decideMigration(process.env);

if (decision.action === "skip") {
  console.log(`[migrate-on-deploy] ${decision.reason}; skipping.`);
  process.exit(0);
}
if (decision.action === "refuse") {
  console.error(`[migrate-on-deploy] refusing to migrate: ${decision.reason}`);
  process.exit(1);
}

console.log(`[migrate-on-deploy] migrating the ${decision.target} database`);
// Prefer a direct (unpooled) connection for DDL when one is configured; a
// transaction pooler works for drizzle's single-transaction migrator, but a
// direct connection is the conventional choice for schema changes.
const result = spawnSync(process.execPath, ["scripts/migrate.mjs"], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: decision.url },
});
process.exit(result.status ?? 1);
