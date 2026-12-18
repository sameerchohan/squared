import { createHash, randomBytes } from "node:crypto";

/**
 * A new invite-link code: 24 random bytes from the CSPRNG, base64url (32
 * characters). Only its SHA-256 is stored, so a database read can't be turned
 * into working links.
 */
export function newInviteCode(): { code: string; hash: string } {
  const code = randomBytes(24).toString("base64url");
  return { code, hash: hashInviteCode(code) };
}

export function hashInviteCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/** A code as it can appear in a URL; anything else is refused before hashing. */
export function isWellFormedCode(code: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(code);
}
