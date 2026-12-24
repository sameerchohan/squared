import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { enforceRateLimit } from "@/server/rate-limit";
import { queueVerificationEmail } from "@/server/verify-email-send";

/** Sends (again) the signed-in user's verification email. */
export const POST = apiHandler(async () => {
  const userId = await requireUserId();
  enforceRateLimit(`verify-email:${userId}`, 3, 15 * 60_000);
  const [user] = await db.select({ verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (user?.verifiedAt) return Response.json({ ok: true, alreadyVerified: true });
  queueVerificationEmail(userId);
  return Response.json({ ok: true, alreadyVerified: false });
});
