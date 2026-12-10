// Runs before `next build` on Vercel (see vercel.json). Applies pending
// migrations to the production database so a deploy can never ship code that
// reads columns the database does not have yet — which is what happened when
// cash settlements, guests and itemised bills went live without 0003–0005.
//
// Only production builds migrate. Preview deployments share the production
// DATABASE_URL on Vercel, so a preview of an unmerged branch must never be
// able to change the production schema.
//
// If a migration fails, the build fails and the previous deployment stays
// live. Migrations are expected to be additive, so the old code keeps working
// against a schema that is ahead of it while the new build rolls out.
import { spawnSync } from "node:child_process";

const env = process.env.VERCEL_ENV;
if (env !== "production") {
  console.log(`[migrate-on-deploy] VERCEL_ENV=${env ?? "unset"}; skipping.`);
  process.exit(0);
}

// Prefer a direct (unpooled) connection for DDL when one is configured; a
// transaction pooler works for drizzle's single-transaction migrator, but a
// direct connection is the conventional choice for schema changes.
const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error("[migrate-on-deploy] DATABASE_URL is not set");
  process.exit(1);
}

const result = spawnSync(process.execPath, ["scripts/migrate.mjs"], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_URL: url },
});
process.exit(result.status ?? 1);
