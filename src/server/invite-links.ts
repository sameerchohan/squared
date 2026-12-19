import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { groupInviteLinks, groups, users } from "@/db/schema";
import { appUrl } from "./config";
import { ApiError } from "./errors";
import { joinGroupInTx } from "./group-join";
import { decryptInviteCode, encryptInviteCode, hashInviteCode, isWellFormedCode, newInviteCode } from "./invite-codes";

export const LINK_DURATIONS = { "24h": 1, "7d": 7, "30d": 30 } as const;
export type LinkDuration = keyof typeof LINK_DURATIONS;
const DEFAULT_DAYS = 7;
const DEFAULT_MAX_USES = 25;

/** One answer for every link that can't be used, so a code can't be probed. */
export const LINK_UNUSABLE = "This link has expired or isn't valid. Ask someone in the group for a new one.";

const daysFromNow = (d: number) => new Date(Date.now() + d * 86_400_000);
const urlFor = (code: string) => `${appUrl()}/join/${code}`;

function usable(link: { revokedAt: Date | null; expiresAt: Date; useCount: number; maxUses: number }) {
  return !link.revokedAt && link.expiresAt.getTime() > Date.now() && link.useCount < link.maxUses;
}

function describe(link: typeof groupInviteLinks.$inferSelect) {
  const code = decryptInviteCode(link.codeCiphertext);
  return {
    url: code ? urlFor(code) : null,
    expiresAt: link.expiresAt.toISOString(),
    maxUses: link.maxUses,
    useCount: link.useCount,
  };
}

/**
 * The group's current link for a member to share, made if there isn't a
 * usable one. A link that has expired or run out of uses is retired and a
 * new one takes its place, so sharing always hands out something that works.
 */
export async function getOrCreateLink(groupId: string, userId: string) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"link:" + groupId}))`);
    const [current] = await tx
      .select()
      .from(groupInviteLinks)
      .where(and(eq(groupInviteLinks.groupId, groupId), isNull(groupInviteLinks.revokedAt)))
      .limit(1);
    if (current && usable(current) && decryptInviteCode(current.codeCiphertext)) return describe(current);
    if (current) {
      await tx.update(groupInviteLinks).set({ revokedAt: new Date() }).where(eq(groupInviteLinks.id, current.id));
    }
    const { code, hash } = newInviteCode();
    const [created] = await tx
      .insert(groupInviteLinks)
      .values({
        groupId,
        createdBy: userId,
        codeHash: hash,
        codeCiphertext: encryptInviteCode(code),
        expiresAt: daysFromNow(DEFAULT_DAYS),
        maxUses: current?.maxUses ?? DEFAULT_MAX_USES,
      })
      .returning();
    return describe(created);
  });
}

/** Owner: how long the current link lasts and how many can use it. */
export async function configureLink(groupId: string, userId: string, opts: { duration?: LinkDuration; maxUses?: number }) {
  await getOrCreateLink(groupId, userId);
  const set: Partial<typeof groupInviteLinks.$inferInsert> = {};
  if (opts.duration) set.expiresAt = daysFromNow(LINK_DURATIONS[opts.duration]);
  if (opts.maxUses !== undefined) set.maxUses = opts.maxUses;
  const [updated] = await db
    .update(groupInviteLinks)
    .set(set)
    .where(and(eq(groupInviteLinks.groupId, groupId), isNull(groupInviteLinks.revokedAt), sql`${groupInviteLinks.useCount} <= ${opts.maxUses ?? 50}`))
    .returning();
  if (!updated) throw new ApiError(409, "More people have already used this link than that. Reset it instead.");
  return describe(updated);
}

/** Owner: the current link stops working at once; the next share makes a new one. */
export async function resetLink(groupId: string) {
  await db
    .update(groupInviteLinks)
    .set({ revokedAt: new Date() })
    .where(and(eq(groupInviteLinks.groupId, groupId), isNull(groupInviteLinks.revokedAt)));
}

async function findUsable(code: string) {
  if (!isWellFormedCode(code)) return null;
  const [row] = await db
    .select({ link: groupInviteLinks, groupName: groups.name, emoji: groups.emoji, archivedAt: groups.archivedAt, deletedAt: groups.deletedAt, inviterName: users.name })
    .from(groupInviteLinks)
    .innerJoin(groups, eq(groups.id, groupInviteLinks.groupId))
    .leftJoin(users, eq(users.id, groupInviteLinks.createdBy))
    .where(eq(groupInviteLinks.codeHash, hashInviteCode(code)))
    .limit(1);
  if (!row || !usable(row.link) || row.deletedAt || row.archivedAt) return null;
  return row;
}

/** "Jay P." from "Jay Patel": all a stranger with the link gets to see. */
export function shortName(name: string | null): string {
  if (!name) return "Someone";
  const [first, ...rest] = name.trim().split(/\s+/);
  const last = rest.at(-1);
  return last ? `${first} ${last[0].toUpperCase()}.` : first;
}

/**
 * What anyone holding the link sees before signing in: the group's name and
 * emoji, and who made the link, by first name and initial. No members, no
 * amounts.
 */
export async function previewLink(code: string) {
  const row = await findUsable(code);
  if (!row) return null;
  return { groupName: row.groupName, emoji: row.emoji, inviter: shortName(row.inviterName) };
}

/**
 * Joins the signed-in person to the link's group. The link is locked while
 * its use is counted, so two people joining at once can't push it past its
 * limit. Joining a group you're already in uses nothing.
 */
export async function joinWithCode(userId: string, code: string) {
  if (!isWellFormedCode(code)) throw new ApiError(404, LINK_UNUSABLE);
  return db.transaction(async (tx) => {
    const [link] = await tx
      .select()
      .from(groupInviteLinks)
      .where(eq(groupInviteLinks.codeHash, hashInviteCode(code)))
      .for("update")
      .limit(1);
    if (!link || !usable(link)) throw new ApiError(404, LINK_UNUSABLE);
    // A link to a group that's been archived or deleted is just a link that
    // doesn't work, the same answer as any other.
    const [group] = await tx.select({ archivedAt: groups.archivedAt, deletedAt: groups.deletedAt }).from(groups).where(eq(groups.id, link.groupId)).limit(1);
    if (!group || group.archivedAt || group.deletedAt) throw new ApiError(404, LINK_UNUSABLE);
    const result = await joinGroupInTx(tx, userId, link.groupId);
    if (!result.alreadyMember) {
      await tx.update(groupInviteLinks).set({ useCount: sql`${groupInviteLinks.useCount} + 1` }).where(eq(groupInviteLinks.id, link.id));
    }
    return { groupId: link.groupId, ...result };
  });
}
