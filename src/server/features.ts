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
 * Which deployment this is, for the environment banner. APP_ENV is the
 * explicit answer (the deploy script reads it too, to decide whether dev may
 * migrate). Without it, Vercel's own VERCEL_ENV decides, so production never
 * shows a banner just because a variable was missed, and a preview of a
 * feature branch says it's a preview rather than claiming to be dev.
 */
export type AppEnv = "prod" | "dev" | "preview" | "local";

export function appEnv(): AppEnv {
  const env = process.env.APP_ENV;
  if (env === "prod" || env === "dev") return env;
  if (process.env.VERCEL_ENV === "production") return "prod";
  if (process.env.VERCEL_ENV === "preview") return "preview";
  return "local";
}
