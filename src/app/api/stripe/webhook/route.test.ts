import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "./route";

afterEach(() => vi.unstubAllEnvs());

describe("the webhook route where Stripe is off", () => {
  it("answers 404, without reading the body or checking a signature", async () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_x");
    const res = await POST(
      new Request("http://test/api/stripe/webhook", { method: "POST", headers: { "stripe-signature": "t=1,v1=x" }, body: "{}" }),
      {}
    );
    expect(res.status).toBe(404);
  });

  it("checks signatures where Stripe is on", async () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_51Example000000000000000000");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_test");
    const unsigned = await POST(new Request("http://test/", { method: "POST", body: "{}" }), {});
    expect(unsigned.status).toBe(400);
    const forged = await POST(
      new Request("http://test/", { method: "POST", headers: { "stripe-signature": "t=1,v1=deadbeef" }, body: "{}" }),
      {}
    );
    expect(forged.status).toBe(400);
  });
});
