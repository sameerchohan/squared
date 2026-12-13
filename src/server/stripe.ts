import Stripe from "stripe";
import { ApiError } from "./errors";
import { stripePaymentsEnabled } from "./features";

let client: Stripe | null = null;

/**
 * Live keys are refused in every environment, prod included. Squared moves
 * money between friends, which is peer-to-peer money transmission: Stripe
 * restricts it, and doing it for real needs licensing this project doesn't
 * have. Stripe runs in test mode on dev only, to show the payment
 * engineering; real settlements hand off to licensed apps instead. See
 * DECISIONS.md, "Real settlements hand off to licensed apps".
 *
 * Checked in code rather than left to whoever sets the env vars, because a
 * live key pasted into the wrong field is exactly the mistake a checklist
 * doesn't catch.
 */
export function isLiveStripeKey(key: string): boolean {
  return key.startsWith("sk_live_") || key.startsWith("rk_live_");
}

/**
 * Lazily constructed so the app boots (and builds) without Stripe configured;
 * routes that need Stripe fail with an explicit 503 instead of a crash.
 *
 * Both guards run on every call, not just the first, so a cached client can't
 * outlive the flag being turned off.
 */
export function getStripe(): Stripe {
  if (!stripePaymentsEnabled()) {
    throw new ApiError(503, "Payments through Stripe aren't available here");
  }
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) {
    throw new ApiError(503, "Stripe is not configured on this server");
  }
  if (isLiveStripeKey(key)) {
    console.error(
      "Refusing a live Stripe key: Squared only runs Stripe in test mode (DECISIONS.md)."
    );
    throw new ApiError(503, "Stripe is not configured on this server");
  }
  client ??= new Stripe(key);
  return client;
}

/**
 * Stripe delivers events about connected accounts (account.updated) through a
 * Connect endpoint, and events about the platform's own charges
 * (checkout.session.*) through a regular one. Two endpoints means two signing
 * secrets, so this accepts a comma-separated list and the verifier tries each.
 *
 * The local `stripe listen` forwarder issues a single secret covering both,
 * which is why one value is also valid.
 */
export function getWebhookSecrets(): string[] {
  const raw = process.env.STRIPE_WEBHOOK_SECRET;
  const secrets = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (secrets.length === 0) {
    throw new ApiError(503, "Stripe webhooks are not configured");
  }
  return secrets;
}
