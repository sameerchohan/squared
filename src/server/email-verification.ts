import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { decodeJwt, jwtVerify, SignJWT } from "jose";
import { db } from "@/db";
import { users } from "@/db/schema";
import { ApiError } from "./errors";

const VERIFY_TTL_SECONDS = 24 * 60 * 60;

/**
 * Email verification tokens, stateless like password resets
 * (password-reset.ts): a short-lived JWT for the user, signed with a key
 * derived from the server secret and the address being verified. Changing the
 * account's email changes the key, so a link sent to the old address can
 * never verify the new one. Verifying twice is harmless, so there is nothing
 * to revoke and no table to keep.
 */
function verifyKey(email: string): Uint8Array {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    console.error("JWT_SECRET is not set: email verification can't be issued");
    throw new ApiError(503, "Email verification isn't configured on this server yet.");
  }
  return new Uint8Array(createHash("sha256").update(`${secret}:emailverify:${email.toLowerCase()}`).digest());
}

export async function mintVerifyToken(user: { id: string; email: string }): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(user.id)
    .setIssuedAt()
    .setExpirationTime(`${VERIFY_TTL_SECONDS}s`)
    .sign(verifyKey(user.email));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Which user a token claims to be for, unverified: it only picks the row whose email then has to check out. */
export function readVerifySubject(token: string): string | null {
  try {
    const { sub } = decodeJwt(token);
    return typeof sub === "string" && UUID_RE.test(sub) ? sub : null;
  } catch {
    return null;
  }
}

/** True when the token is intact, unexpired, and issued for this user at this address. */
export async function checkVerifyToken(token: string, user: { id: string; email: string }): Promise<boolean> {
  try {
    const { payload } = await jwtVerify(token, verifyKey(user.email), { algorithms: ["HS256"] });
    return payload.sub === user.id;
  } catch {
    return false;
  }
}

/**
 * Marks the account verified if the token is good. Returns what happened,
 * nothing more: the caller shows the same "didn't work" for every failure.
 */
export async function consumeVerifyToken(token: string): Promise<"verified" | "invalid"> {
  const subject = readVerifySubject(token);
  if (!subject) return "invalid";
  const [user] = await db
    .select({ id: users.id, email: users.email, verifiedAt: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, subject))
    .limit(1);
  if (!user || !(await checkVerifyToken(token, user))) return "invalid";
  if (!user.verifiedAt) {
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, user.id));
  }
  return "verified";
}
