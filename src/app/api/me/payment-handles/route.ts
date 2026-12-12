import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { APP_NAMES, hasHandleFor, paymentHandlesSchema } from "@/lib/payment-handles";
import { requireUserId } from "@/server/auth";
import { apiHandler, ApiError } from "@/server/errors";
import { enforceRateLimit } from "@/server/rate-limit";

const columns = {
  venmoUsername: users.venmoUsername,
  cashappCashtag: users.cashappCashtag,
  phoneE164: users.phoneE164,
  zelleContact: users.zelleContact,
  preferredPaymentApp: users.preferredPaymentApp,
};

async function load(userId: string) {
  const [row] = await db.select(columns).from(users).where(eq(users.id, userId)).limit(1);
  if (!row) throw new ApiError(401, "Not signed in");
  return row;
}

/** Your own ways to get paid, for the account page. Nobody else's. */
export const GET = apiHandler(async () => {
  const userId = await requireUserId();
  return Response.json({ handles: await load(userId) });
});

/**
 * Updates the fields sent, and only those. Values are cleaned the same way
 * everywhere (lib/payment-handles.ts); a preferred app has to be one the
 * person can actually be paid through once this update is applied.
 */
export const PATCH = apiHandler(async (req) => {
  const userId = await requireUserId();
  enforceRateLimit(`payment-handles:${userId}`, 20, 60_000);

  const update = paymentHandlesSchema.parse(await req.json());
  const merged = { ...(await load(userId)), ...update };

  // Clearing the handle for your preferred app clears the preference too,
  // rather than refusing the save; choosing a preference you can't be paid
  // through is refused, because it's something you asked for directly.
  if (merged.preferredPaymentApp && !hasHandleFor(merged, merged.preferredPaymentApp as keyof typeof APP_NAMES)) {
    if ("preferredPaymentApp" in update) {
      throw new ApiError(400, `Add your ${APP_NAMES[merged.preferredPaymentApp as keyof typeof APP_NAMES]} details before making it your preferred app.`);
    }
    merged.preferredPaymentApp = null;
  }

  await db.update(users).set(merged).where(eq(users.id, userId));
  return Response.json({ handles: await load(userId) });
});
