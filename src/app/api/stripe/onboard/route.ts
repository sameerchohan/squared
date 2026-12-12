import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { apiHandler, ApiError } from "@/server/errors";
import { clientIp, enforceRateLimit } from "@/server/rate-limit";
import { appUrl } from "@/server/config";
import { stripePaymentsEnabled } from "@/server/features";
import { getStripe } from "@/server/stripe";
import { isUnreachableAccountError } from "@/lib/stripe-account-errors";

/**
 * Starts (or resumes) Stripe Connect onboarding: creates the Express account
 * on first call, then returns a fresh account-link URL. Status transitions
 * are driven by account.updated webhooks, not by this route.
 */
export const POST = apiHandler(async (req) => {
  // Stripe is dev-only (DECISIONS.md); elsewhere this route doesn't exist.
  if (!stripePaymentsEnabled()) throw new ApiError(404, "Not found");
  const userId = await requireUserId();
  enforceRateLimit(`onboard:${clientIp(req)}`, 10, 60_000);

  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) {
    throw new ApiError(401, "Not signed in");
  }

  const stripe = getStripe();
  const createLink = (account: string) =>
    stripe.accountLinks.create({
      account,
      refresh_url: `${appUrl()}/?stripe=refresh`,
      return_url: `${appUrl()}/?stripe=return`,
      type: "account_onboarding",
    });

  // Resuming an existing account is the common case, so it is tried first.
  // If the stored account turns out to be unreachable with this platform's
  // key (created under another Stripe account, or deleted), it is dropped
  // and a new one is made, rather than leaving the user stuck on an error
  // they can do nothing about.
  let replacing: string | null = null;
  if (user.stripeAccountId) {
    try {
      const link = await createLink(user.stripeAccountId);
      return Response.json({ url: link.url });
    } catch (error) {
      if (!isUnreachableAccountError(error)) throw error;
      console.warn(
        `Stripe account ${user.stripeAccountId} for user ${user.id} is unreachable with this key; replacing it.`
      );
      replacing = user.stripeAccountId;
      await db
        .update(users)
        .set({ stripeAccountId: null, stripeOnboardingStatus: "not_started" })
        .where(eq(users.id, user.id));
    }
  }

  // The idempotency key pins account creation to this user, so a double
  // click can't create two Stripe accounts. A replacement gets its own key,
  // so Stripe can't answer with the cached response for the dead account.
  const account = await stripe.accounts.create(
    {
      type: "express",
      email: user.email,
      capabilities: { transfers: { requested: true } },
    },
    {
      idempotencyKey: replacing
        ? `acct-create-${user.id}-replaces-${replacing}`
        : `acct-create-${user.id}`,
    }
  );
  await db
    .update(users)
    .set({ stripeAccountId: account.id, stripeOnboardingStatus: "pending" })
    .where(eq(users.id, user.id));

  const link = await createLink(account.id);
  return Response.json({ url: link.url });
});
