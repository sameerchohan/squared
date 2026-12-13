import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./errors";
import { getStripe, isLiveStripeKey } from "./stripe";

// A syntactically plausible test key; constructing the client makes no
// network call, so nothing here reaches Stripe.
const TEST_KEY = "sk_test_51Example000000000000000000";

describe("isLiveStripeKey", () => {
  it("refuses secret and restricted live keys", () => {
    expect(isLiveStripeKey("sk_live_abc")).toBe(true);
    expect(isLiveStripeKey("rk_live_abc")).toBe(true);
  });
  it("accepts test keys", () => {
    expect(isLiveStripeKey("sk_test_abc")).toBe(false);
    expect(isLiveStripeKey("rk_test_abc")).toBe(false);
  });
});

describe("getStripe", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  function expect503(fn: () => unknown) {
    try {
      fn();
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).status).toBe(503);
      return;
    }
    throw new Error("expected getStripe to throw");
  }

  it("refuses to run when Stripe payments are disabled, even with a key", () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "");
    vi.stubEnv("STRIPE_SECRET_KEY", TEST_KEY);
    expect503(() => getStripe());
  });

  it("treats anything but exactly 'true' as disabled", () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "1");
    vi.stubEnv("STRIPE_SECRET_KEY", TEST_KEY);
    expect503(() => getStripe());
  });

  it("refuses a live key, in every environment", () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
    for (const appEnv of ["prod", "dev", ""]) {
      vi.stubEnv("APP_ENV", appEnv);
      vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_51Example");
      expect503(() => getStripe());
      vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_51Example");
      expect503(() => getStripe());
    }
  });

  it("refuses once disabled even after a client was built", () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
    vi.stubEnv("STRIPE_SECRET_KEY", TEST_KEY);
    expect(getStripe()).toBeDefined();
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "");
    expect503(() => getStripe());
  });

  it("returns a client for a test key when enabled", () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
    vi.stubEnv("STRIPE_SECRET_KEY", TEST_KEY);
    expect(getStripe()).toBe(getStripe());
  });
});
