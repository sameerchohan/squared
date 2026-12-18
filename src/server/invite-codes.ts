import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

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

function linkKey(): Buffer {
  const secret = process.env.JWT_SECRET;
  if (!secret) throw new Error("JWT_SECRET is not set");
  return createHash("sha256").update(`${secret}:invitelink`).digest();
}

/** AES-256-GCM: iv.tag.ciphertext, base64url. */
export function encryptInviteCode(code: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", linkKey(), iv);
  const body = Buffer.concat([cipher.update(code, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), body].map((b) => b.toString("base64url")).join(".");
}

/** The code back, or null if it was tampered with or encrypted under another secret. */
export function decryptInviteCode(stored: string): string | null {
  try {
    const [iv, tag, body] = stored.split(".").map((p) => Buffer.from(p, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", linkKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
