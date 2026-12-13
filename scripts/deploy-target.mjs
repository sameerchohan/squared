// Decides whether a Vercel build may migrate the database it is pointed at.
// Kept free of I/O so the rules can be tested without a database or a deploy.
//
// Two builds migrate:
//  - prod: VERCEL_ENV=production, against the production database.
//  - dev: a Preview build of the long-lived `dev` branch with APP_ENV=dev,
//    against its own Neon branch. Vercel scopes dev's DATABASE_URL to that git
//    branch, so its migrations land where its code runs.
// Previews of any other branch skip. Vercel gives every preview the general
// Preview variables, which point at the production database, so an unmerged
// branch must never be able to change the production schema.
//
// The dev guard: a dev build refuses to migrate a database whose host is the
// production one. If the branch-scoped DATABASE_URL were ever missing or
// mistyped, the dev build would fall back to the general Preview value, which
// is production, and run dev's unreviewed migrations on real data. Refusing
// when the production host isn't known at all is deliberate: the guard has to
// be able to prove the databases differ, not assume it.

/** Neon serves the same endpoint pooled and direct; compare the endpoint. */
export function normalizeHost(host) {
  return (host ?? "").trim().toLowerCase().replace("-pooler.", ".");
}

export function hostOf(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

/**
 * @returns {{ action: "skip", reason: string } | { action: "migrate", url: string, target: "prod" | "dev" } | { action: "refuse", reason: string }}
 */
export function decideMigration(env) {
  const url = env.DATABASE_URL_UNPOOLED || env.DATABASE_URL;

  if (env.VERCEL_ENV === "production") {
    if (!url) return { action: "refuse", reason: "DATABASE_URL is not set" };
    return { action: "migrate", url, target: "prod" };
  }

  const isDev =
    env.VERCEL_ENV === "preview" &&
    env.VERCEL_GIT_COMMIT_REF === "dev" &&
    env.APP_ENV === "dev";
  if (!isDev) {
    return {
      action: "skip",
      reason: `VERCEL_ENV=${env.VERCEL_ENV ?? "unset"}, branch=${env.VERCEL_GIT_COMMIT_REF ?? "unset"}, APP_ENV=${env.APP_ENV ?? "unset"}`,
    };
  }

  if (!url) return { action: "refuse", reason: "DATABASE_URL is not set" };
  const target = hostOf(url);
  if (!target) return { action: "refuse", reason: "DATABASE_URL is not a valid URL" };

  // PROD_DATABASE_HOST is set by hand; the Neon integration's own variables
  // name the production endpoint too, and are used as a second source.
  const prodHosts = [
    env.PROD_DATABASE_HOST,
    env.squared_storage_PGHOST,
    env.squared_storage_PGHOST_UNPOOLED,
  ]
    .filter(Boolean)
    .map(normalizeHost);
  if (prodHosts.length === 0) {
    return {
      action: "refuse",
      reason: "PROD_DATABASE_HOST is not set, so this dev build can't prove it isn't pointed at production",
    };
  }
  if (prodHosts.includes(normalizeHost(target))) {
    return {
      action: "refuse",
      reason: "DATABASE_URL points at the production database; check the dev-scoped DATABASE_URL in Vercel",
    };
  }
  return { action: "migrate", url, target: "dev" };
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "postgres", "db"]);

/**
 * Whether `seed.mjs --reset`, which deletes every row of app data, may run
 * against this database. A local database always may. Any other host must be
 * shown not to be production (PROD_DATABASE_HOST set and different), unless
 * the caller passed --allow-production on purpose: reseeding the public demo
 * is a real thing to want, but never something to do by pasting the wrong
 * connection string.
 *
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function checkResetTarget(url, env, { allowProduction = false } = {}) {
  const host = hostOf(url);
  if (!host) return { ok: false, reason: "DATABASE_URL is not a valid URL" };
  if (LOCAL_HOSTS.has(host.toLowerCase())) return { ok: true };

  const prod = env.PROD_DATABASE_HOST ? normalizeHost(env.PROD_DATABASE_HOST) : null;
  const isProd = prod !== null && normalizeHost(host) === prod;
  if (allowProduction) return { ok: true };
  if (isProd) {
    return { ok: false, reason: `${host} is the production database. Pass --allow-production if you really mean to wipe it.` };
  }
  if (prod === null) {
    return { ok: false, reason: "Set PROD_DATABASE_HOST so --reset can check this isn't the production database." };
  }
  return { ok: true };
}
