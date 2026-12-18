// Pure rules for friends and invitations. No I/O.

export const INVITATION_TTL_DAYS = 14;

/** Trimmed and lowercased. Dots and +tags are kept: they can be different real inboxes. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

/**
 * Everything someone might paste into the invite box: separated by commas,
 * semicolons, spaces or newlines, possibly as "Name <email>". Valid addresses
 * come back normalized and de-duplicated, in the order pasted; anything else
 * is reported so the field can say what it couldn't read.
 */
export function splitEmails(input: string): { emails: string[]; invalid: string[] } {
  const angled = input.replace(/[^<>,;\n]*<([^<>]+)>/g, " $1 ");
  const parts = angled.split(/[\s,;]+/).map((p) => p.trim()).filter(Boolean);
  const emails: string[] = [];
  const invalid: string[] = [];
  for (const part of parts) {
    if (EMAIL.test(part)) {
      const email = normalizeEmail(part);
      if (!emails.includes(email)) emails.push(email);
    } else {
      invalid.push(part);
    }
  }
  return { emails, invalid };
}

export function isEmail(value: string): boolean {
  return EMAIL.test(value.trim());
}

/** A friendship is stored once per pair, lower id first. */
export function orderPair(a: string, b: string): [string, string] {
  if (a === b) throw new Error("A friendship needs two different people");
  return a < b ? [a, b] : [b, a];
}

type Invitation = { status: string; expiresAt: Date | string };

/** The status as the person sees it: a pending invite past its date has expired. */
export function effectiveInvitationStatus(inv: Invitation, now: Date = new Date()): string {
  if (inv.status === "pending" && new Date(inv.expiresAt).getTime() <= now.getTime()) return "expired";
  return inv.status;
}

/** Accept and decline need a live invite. */
export function canRespond(inv: Invitation, now: Date = new Date()): boolean {
  return effectiveInvitationStatus(inv, now) === "pending";
}

/**
 * Whether a share held for an invitee counts toward balances. While they
 * might still join, it does; once they've declined, been uninvited, or let it
 * expire, it doesn't, and the payer covers it until the expense is re-split.
 */
export function invitationShareCounts(inv: Invitation, now: Date = new Date()): boolean {
  const status = effectiveInvitationStatus(inv, now);
  return status === "pending" || status === "accepted";
}
