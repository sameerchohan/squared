import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { runAfterResponse } from "./background";
import { appUrl } from "./config";
import { mintVerifyToken } from "./email-verification";
import { sendVerificationEmail } from "./mailer";

/** Emails a verification link after the response, unless the account is already verified. */
export function queueVerificationEmail(userId: string): void {
  runAfterResponse(`verify-email user=${userId}`, async () => {
    const [user] = await db
      .select({ id: users.id, email: users.email, name: users.name, verifiedAt: users.emailVerifiedAt })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    if (!user || user.verifiedAt) return;
    const token = await mintVerifyToken(user);
    await sendVerificationEmail({
      to: user.email,
      name: user.name,
      userId: user.id,
      link: `${appUrl()}/verify-email?token=${encodeURIComponent(token)}`,
    });
  });
}
