import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { createSession, hashPassword } from "@/server/auth";
import { apiHandler, ApiError, isUniqueViolation } from "@/server/errors";
import { clientIp, enforceRateLimit } from "@/server/rate-limit";
import { queueVerificationEmail } from "@/server/verify-email-send";

const registerSchema = z.object({
  email: z.email().transform((e) => e.toLowerCase()),
  name: z.string().trim().min(1).max(100),
  // bcrypt silently truncates beyond 72 bytes, so cap the input rather than
  // letting two different long passwords authenticate the same account.
  password: z.string().min(8).max(72),
});

export const POST = apiHandler(async (req) => {
  enforceRateLimit(`register:${clientIp(req)}`, 5, 60_000);
  const { email, name, password } = registerSchema.parse(await req.json());
  const passwordHash = await hashPassword(password);

  let user;
  try {
    [user] = await db
      .insert(users)
      .values({ email, name, passwordHash })
      .returning({ id: users.id, email: users.email, name: users.name });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw new ApiError(409, "An account with that email already exists");
    }
    throw error;
  }

  await createSession(user.id);
  // Sent after the response, so signing up never waits on the mail provider.
  queueVerificationEmail(user.id);
  return Response.json({ user }, { status: 201 });
});
