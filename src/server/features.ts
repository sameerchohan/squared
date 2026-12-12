/**
 * Whether this deployment offers anything that runs through Stripe: bank
 * transfers between members, Connect onboarding, and the webhook that
 * confirms them. Off unless set to exactly "true".
 *
 * Stripe is a dev-only, test-mode feature (DECISIONS.md: real settlements
 * hand off to licensed payment apps). Every Stripe path checks this one
 * function, so prod can't reach Stripe through a route someone forgot to
 * gate, and turning it off is one variable rather than a hunt.
 */
export function stripePaymentsEnabled(): boolean {
  return process.env.STRIPE_PAYMENTS_ENABLED === "true";
}

/**
 * Which deployment this is, for display only (the dev banner). Anything
 * other than "prod" counts as non-production, so a deployment that forgot to
 * set it shows the banner rather than passing itself off as the real app.
 */
export function appEnv(): "prod" | "dev" | "local" {
  const env = process.env.APP_ENV;
  if (env === "prod" || env === "dev") return env;
  return "local";
}
