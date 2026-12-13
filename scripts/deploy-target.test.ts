import { describe, expect, it } from "vitest";
import { checkResetTarget, decideMigration, normalizeHost } from "./deploy-target.mjs";

const PROD = "postgresql://u:p@ep-frosty-star-pooler.c-11.us-east-1.aws.neon.tech/db";
const PROD_DIRECT = "postgresql://u:p@ep-frosty-star.c-11.us-east-1.aws.neon.tech/db";
const DEV = "postgresql://u:p@ep-dev-branch-pooler.c-11.us-east-1.aws.neon.tech/db";
const PROD_HOST = "ep-frosty-star-pooler.c-11.us-east-1.aws.neon.tech";

const devBuild = {
  VERCEL_ENV: "preview",
  VERCEL_GIT_COMMIT_REF: "dev",
  APP_ENV: "dev",
  PROD_DATABASE_HOST: PROD_HOST,
};

describe("decideMigration", () => {
  it("migrates production builds", () => {
    expect(decideMigration({ VERCEL_ENV: "production", DATABASE_URL: PROD })).toEqual({
      action: "migrate",
      url: PROD,
      target: "prod",
    });
  });

  it("prefers the unpooled URL", () => {
    const d = decideMigration({
      VERCEL_ENV: "production",
      DATABASE_URL: PROD,
      DATABASE_URL_UNPOOLED: PROD_DIRECT,
    });
    expect(d).toMatchObject({ action: "migrate", url: PROD_DIRECT });
  });

  it("skips previews of other branches, which see the production DATABASE_URL", () => {
    expect(
      decideMigration({ VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: "feat/x", DATABASE_URL: PROD })
        .action
    ).toBe("skip");
  });

  it("skips a dev-branch preview without APP_ENV=dev", () => {
    expect(
      decideMigration({ ...devBuild, APP_ENV: undefined, DATABASE_URL: DEV }).action
    ).toBe("skip");
  });

  it("skips local and unset environments", () => {
    expect(decideMigration({ DATABASE_URL: DEV }).action).toBe("skip");
  });

  it("migrates the dev database from a dev build", () => {
    expect(decideMigration({ ...devBuild, DATABASE_URL: DEV })).toMatchObject({
      action: "migrate",
      target: "dev",
    });
  });

  it("refuses a dev build pointed at the production host", () => {
    expect(decideMigration({ ...devBuild, DATABASE_URL: PROD }).action).toBe("refuse");
  });

  it("matches the production endpoint pooled or direct", () => {
    expect(decideMigration({ ...devBuild, DATABASE_URL: PROD_DIRECT }).action).toBe("refuse");
    expect(
      decideMigration({ ...devBuild, DATABASE_URL: DEV, DATABASE_URL_UNPOOLED: PROD_DIRECT })
        .action
    ).toBe("refuse");
  });

  it("uses the Neon integration's host when PROD_DATABASE_HOST is absent", () => {
    expect(
      decideMigration({
        ...devBuild,
        PROD_DATABASE_HOST: undefined,
        squared_storage_PGHOST: PROD_HOST,
        DATABASE_URL: PROD,
      }).action
    ).toBe("refuse");
  });

  it("refuses a dev build that can't tell which host is production", () => {
    expect(
      decideMigration({ ...devBuild, PROD_DATABASE_HOST: undefined, DATABASE_URL: DEV }).action
    ).toBe("refuse");
  });

  it("refuses when there is no URL or it doesn't parse", () => {
    expect(decideMigration({ VERCEL_ENV: "production" }).action).toBe("refuse");
    expect(decideMigration({ ...devBuild }).action).toBe("refuse");
    expect(decideMigration({ ...devBuild, DATABASE_URL: "not a url" }).action).toBe("refuse");
  });
});

describe("normalizeHost", () => {
  it("treats Neon's pooled and direct hosts as one endpoint", () => {
    expect(normalizeHost("EP-A-pooler.c-1.neon.tech")).toBe(normalizeHost("ep-a.c-1.neon.tech"));
  });
});

describe("checkResetTarget", () => {
  const env = { PROD_DATABASE_HOST: PROD_HOST };

  it("always allows a local database", () => {
    for (const url of [
      "postgresql://squared:squared@localhost:5432/squared",
      "postgresql://u@127.0.0.1/db",
      "postgresql://u@postgres:5432/db",
    ]) {
      expect(checkResetTarget(url, {})).toEqual({ ok: true });
    }
  });

  it("allows a remote database shown not to be production", () => {
    expect(checkResetTarget(DEV, env)).toEqual({ ok: true });
  });

  it("refuses production, pooled or direct", () => {
    expect(checkResetTarget(PROD, env).ok).toBe(false);
    expect(checkResetTarget(PROD_DIRECT, env).ok).toBe(false);
  });

  it("refuses a remote database when production's host isn't known", () => {
    expect(checkResetTarget(DEV, {}).ok).toBe(false);
  });

  it("allows production only with the explicit flag", () => {
    expect(checkResetTarget(PROD, env, { allowProduction: true })).toEqual({ ok: true });
  });

  it("refuses an unparseable URL", () => {
    expect(checkResetTarget("nope", env).ok).toBe(false);
  });
});
