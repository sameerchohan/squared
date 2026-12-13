import { afterEach, describe, expect, it, vi } from "vitest";
import { appEnv, stripePaymentsEnabled } from "./features";

afterEach(() => vi.unstubAllEnvs());

describe("stripePaymentsEnabled", () => {
  it("is on only for exactly 'true'", () => {
    for (const value of ["", "1", "TRUE", "yes", " true"]) {
      vi.stubEnv("STRIPE_PAYMENTS_ENABLED", value);
      expect(stripePaymentsEnabled()).toBe(false);
    }
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
    expect(stripePaymentsEnabled()).toBe(true);
  });

  it("is off when unset", () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", undefined);
    expect(stripePaymentsEnabled()).toBe(false);
  });
});

describe("appEnv", () => {
  it("uses APP_ENV when it names a known environment", () => {
    vi.stubEnv("VERCEL_ENV", "preview");
    vi.stubEnv("APP_ENV", "dev");
    expect(appEnv()).toBe("dev");
    vi.stubEnv("APP_ENV", "prod");
    expect(appEnv()).toBe("prod");
  });

  it("treats a production build without APP_ENV as prod, so it shows no banner", () => {
    vi.stubEnv("APP_ENV", undefined);
    vi.stubEnv("VERCEL_ENV", "production");
    expect(appEnv()).toBe("prod");
  });

  it("labels other previews as previews, not dev", () => {
    vi.stubEnv("APP_ENV", undefined);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(appEnv()).toBe("preview");
  });

  it("falls back to local, and ignores unknown APP_ENV values", () => {
    vi.stubEnv("VERCEL_ENV", undefined);
    vi.stubEnv("APP_ENV", "staging");
    expect(appEnv()).toBe("local");
  });
});
