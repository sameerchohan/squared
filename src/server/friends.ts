import { and, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { friendPrefs, friendships, groupInvitations, groupMembers, groups, userBlocks, users } from "@/db/schema";

/** Everyone this person has blocked or been blocked by. */
async function blockedIds(userId: string): Promise<Set<string>> {
  const rows = await db
    .select({ a: userBlocks.blockerId, b: userBlocks.blockedId })
    .from(userBlocks)
    .where(or(eq(userBlocks.blockerId, userId), eq(userBlocks.blockedId, userId)));
  return new Set(rows.map((r) => (r.a === userId ? r.b : r.a)));
}

export type Friend = { id: string; name: string; email: string; lastInteractionAt: string; hidden: boolean; groupsTogether: number };

/**
 * This person's accepted friends, and nobody else's. Every query here is
 * scoped by the signed-in user's own id; there is no way to ask for anyone
 * else's list.
 */
export async function listFriends(userId: string): Promise<Friend[]> {
  const blocked = await blockedIds(userId);
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      lastInteractionAt: friendships.lastInteractionAt,
      hidden: sql<boolean>`coalesce(${friendPrefs.hiddenFromSuggestions}, false)`,
      // Live groups both are in now, for "In 2 groups together".
      groupsTogether: sql<number>`(
        SELECT count(*)::int FROM ${groupMembers} mine
        JOIN ${groupMembers} theirs ON theirs.group_id = mine.group_id
        JOIN ${groups} g ON g.id = mine.group_id
        WHERE mine.user_id = ${userId} AND theirs.user_id = ${users.id} AND g.deleted_at IS NULL
      )`,
    })
    .from(friendships)
    .innerJoin(
      users,
      sql`${users.id} = CASE WHEN ${friendships.userLowId} = ${userId} THEN ${friendships.userHighId} ELSE ${friendships.userLowId} END`
    )
    .leftJoin(friendPrefs, and(eq(friendPrefs.userId, userId), eq(friendPrefs.friendId, users.id)))
    .where(and(eq(friendships.status, "accepted"), or(eq(friendships.userLowId, userId), eq(friendships.userHighId, userId))));
  return rows
    .filter((r) => !blocked.has(r.id))
    .map((r) => ({ ...r, lastInteractionAt: r.lastInteractionAt.toISOString() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Everything the add-people sheet offers: past groups to copy from, recent
 * friends, and all friends A to Z, each marked if they're already in or
 * invited to the group being added to. Built only from this person's own
 * groups and friends; there is no search of anyone else.
 */
export async function suggestions(userId: string, forGroupId: string | null) {
  const friends = await listFriends(userId);
  const friendIds = new Set(friends.map((f) => f.id));
  const blocked = await blockedIds(userId);

  let inGroup = new Map<string, "member" | "invited">();
  if (forGroupId) {
    const members = await db.select({ id: groupMembers.userId }).from(groupMembers).where(eq(groupMembers.groupId, forGroupId));
    const invited = await db
      .select({ id: groupInvitations.inviteeUserId })
      .from(groupInvitations)
      .where(
        and(
          eq(groupInvitations.groupId, forGroupId),
          inArray(groupInvitations.status, ["pending", "suppressed"]),
          gt(groupInvitations.expiresAt, sql`now()`)
        )
      );
    inGroup = new Map([
      ...invited.filter((r) => r.id).map((r) => [r.id!, "invited"] as const),
      ...members.map((r) => [r.id, "member"] as const),
    ]);
  }
  const mark = (f: Friend) => ({ id: f.id, name: f.name, email: f.email, hidden: f.hidden, status: inGroup.get(f.id) ?? null });

  // My most recent other groups, with their other members who are still my
  // friends (a removed or blocked friend isn't re-suggested through a group).
  const myGroups = await db
    .select({ id: groups.id, name: groups.name, emoji: groups.emoji, createdAt: groups.createdAt })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(and(eq(groupMembers.userId, userId), isNull(groups.deletedAt), forGroupId ? ne(groups.id, forGroupId) : sql`true`))
    .orderBy(desc(groups.createdAt))
    .limit(6);
  const pastGroups = [];
  for (const g of myGroups) {
    const others = await db
      .select({ id: users.id })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(and(eq(groupMembers.groupId, g.id), ne(groupMembers.userId, userId)));
    const people = others
      .map((o) => friends.find((f) => f.id === o.id))
      .filter((f): f is Friend => Boolean(f) && !blocked.has(f!.id))
      .map(mark);
    if (people.length > 0) pastGroups.push({ id: g.id, name: g.name, emoji: g.emoji, people });
  }

  const recent = [...friends]
    .filter((f) => !f.hidden)
    .sort((a, b) => b.lastInteractionAt.localeCompare(a.lastInteractionAt))
    .slice(0, 8)
    .map(mark);

  return { pastGroups, recent, all: friends.filter((f) => friendIds.has(f.id)).map(mark) };
}
