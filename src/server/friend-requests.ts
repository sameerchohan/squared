import { and, count, desc, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, type DbTransaction } from "@/db";
import { friendPrefs, friendRequests, friendships, groupInvitations, groupMembers, groups, userBlocks, users } from "@/db/schema";
import { normalizeEmail, orderPair } from "@/lib/social";
import { ApiError } from "./errors";

export const FRIEND_REQUEST_TTL_DAYS = 30;
const HOURLY_LIMIT = 20;
const DAILY_LIMIT = 100;

/** The one message for a request that isn't the caller's to see. */
const NOT_FOUND = "This request is no longer available.";

async function eitherBlocked(a: string, b: string, tx: Pick<DbTransaction, "select"> = db) {
  const [row] = await tx
    .select({ x: userBlocks.blockerId })
    .from(userBlocks)
    .where(or(and(eq(userBlocks.blockerId, a), eq(userBlocks.blockedId, b)), and(eq(userBlocks.blockerId, b), eq(userBlocks.blockedId, a))))
    .limit(1);
  return Boolean(row);
}

async function friendshipStatus(a: string, b: string, tx: Pick<DbTransaction, "select"> = db) {
  const [low, high] = orderPair(a, b);
  const [row] = await tx
    .select({ status: friendships.status })
    .from(friendships)
    .where(and(eq(friendships.userLowId, low), eq(friendships.userHighId, high)))
    .limit(1);
  return row?.status ?? null;
}

/** Makes two people friends by request, or freshens a friendship they already have. */
async function befriend(tx: DbTransaction, a: string, b: string, requestedBy: string) {
  const [low, high] = orderPair(a, b);
  const now = new Date();
  await tx
    .insert(friendships)
    .values({ userLowId: low, userHighId: high, status: "accepted", source: "request", requestedBy, acceptedAt: now, lastInteractionAt: now })
    .onConflictDoUpdate({
      target: [friendships.userLowId, friendships.userHighId],
      set: { status: "accepted", acceptedAt: sql`coalesce(${friendships.acceptedAt}, now())`, lastInteractionAt: now },
    });
}

/**
 * Asks whoever has this address to be friends.
 *
 * Always the same answer, with or without an account behind the address,
 * so it can't be used to find out who's on Squared. A request to someone
 * who has blocked the sender is stored as suppressed: counted toward the
 * limits, listed as "Sent" like any other, and never shown to them. Two
 * people who ask for each other become friends at once, but only when the
 * sender has verified their own address, since that's the address the
 * other person asked for.
 */
export async function sendFriendRequest(requesterId: string, rawEmail: string): Promise<void> {
  const email = normalizeEmail(rawEmail);
  const [me] = await db.select({ email: users.email, verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, requesterId)).limit(1);
  if (!me) throw new ApiError(401, "Not signed in");

  // Durable limits, counted from the database, and counted the same for
  // every address, so a limit can't hint at which ones have accounts.
  const [{ hour }] = await db
    .select({ hour: count() })
    .from(friendRequests)
    .where(and(eq(friendRequests.requesterId, requesterId), gt(friendRequests.createdAt, sql`now() - interval '1 hour'`)));
  const [{ day }] = await db
    .select({ day: count() })
    .from(friendRequests)
    .where(and(eq(friendRequests.requesterId, requesterId), gt(friendRequests.createdAt, sql`now() - interval '1 day'`)));
  if (hour >= HOURLY_LIMIT || day >= DAILY_LIMIT) throw new ApiError(429, "That's a lot of friend requests. Try again a little later.");

  if (email === me.email) return;

  await db.transaction(async (tx) => {
    // One open request per sender and address. Serialized per sender, so two
    // quick taps can't both insert.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"friend-request:" + requesterId}))`);
    // A lapsed one is still "pending" in storage; close it so a new one can
    // take its place.
    await tx
      .update(friendRequests)
      .set({ status: "canceled", respondedAt: new Date() })
      .where(
        and(
          eq(friendRequests.requesterId, requesterId),
          eq(friendRequests.email, email),
          inArray(friendRequests.status, ["pending", "suppressed"]),
          lte(friendRequests.expiresAt, sql`now()`)
        )
      );
    const [open] = await tx
      .select({ id: friendRequests.id })
      .from(friendRequests)
      .where(and(eq(friendRequests.requesterId, requesterId), eq(friendRequests.email, email), inArray(friendRequests.status, ["pending", "suppressed"])))
      .limit(1);
    // A declined one still reads "Sent" to the sender until it lapses, so a
    // repeat is answered the same way as a request that's still waiting.
    const [declinedLive] = await tx
      .select({ id: friendRequests.id })
      .from(friendRequests)
      .where(and(eq(friendRequests.requesterId, requesterId), eq(friendRequests.email, email), eq(friendRequests.status, "declined"), gt(friendRequests.expiresAt, sql`now()`)))
      .limit(1);
    if (open || declinedLive) return;

    const expiresAt = new Date(Date.now() + FRIEND_REQUEST_TTL_DAYS * 86_400_000);
    const [account] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (account) {
      if ((await friendshipStatus(requesterId, account.id, tx)) === "accepted") return;
      if (await eitherBlocked(requesterId, account.id, tx)) {
        await tx.insert(friendRequests).values({ requesterId, email, status: "suppressed", expiresAt });
        return;
      }
      // They asked for me already: we both want this.
      const [theirs] = me.verifiedAt
        ? await tx
            .select({ id: friendRequests.id })
            .from(friendRequests)
            .where(and(eq(friendRequests.requesterId, account.id), eq(friendRequests.email, me.email), eq(friendRequests.status, "pending"), gt(friendRequests.expiresAt, sql`now()`)))
            .limit(1)
        : [];
      if (theirs) {
        const now = new Date();
        await tx.update(friendRequests).set({ status: "accepted", respondedAt: now }).where(eq(friendRequests.id, theirs.id));
        await tx.insert(friendRequests).values({ requesterId, email, status: "accepted", respondedAt: now, expiresAt });
        await befriend(tx, requesterId, account.id, account.id);
        return;
      }
    }
    await tx.insert(friendRequests).values({ requesterId, email, status: "pending", expiresAt });
  });
}

/**
 * Requests waiting on this person: made to their address, once they've
 * verified it, from someone neither blocked nor already a friend.
 */
export async function receivedFriendRequests(userId: string) {
  const [me] = await db.select({ email: users.email, verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (!me?.verifiedAt) return [];
  const rows = await db
    .select({ id: friendRequests.id, requesterId: users.id, name: users.name, email: users.email, createdAt: friendRequests.createdAt })
    .from(friendRequests)
    .innerJoin(users, eq(users.id, friendRequests.requesterId))
    .where(and(eq(friendRequests.email, me.email), eq(friendRequests.status, "pending"), gt(friendRequests.expiresAt, sql`now()`)))
    .orderBy(desc(friendRequests.createdAt));
  const out = [];
  for (const r of rows) {
    if (r.requesterId === userId) continue;
    if (await eitherBlocked(userId, r.requesterId)) continue;
    if ((await friendshipStatus(userId, r.requesterId)) === "accepted") continue;
    out.push({ id: r.id, userId: r.requesterId, name: r.name, email: r.email, createdAt: r.createdAt.toISOString() });
  }
  return out;
}

/**
 * Requests this person sent that haven't become friendships: shown by the
 * address they typed, never by an account name, and a declined or
 * suppressed one looks the same as one still waiting.
 */
export async function sentFriendRequests(userId: string) {
  const rows = await db
    .select({ id: friendRequests.id, email: friendRequests.email, createdAt: friendRequests.createdAt })
    .from(friendRequests)
    .where(and(eq(friendRequests.requesterId, userId), inArray(friendRequests.status, ["pending", "suppressed", "declined"]), gt(friendRequests.expiresAt, sql`now()`)))
    .orderBy(desc(friendRequests.createdAt));
  return rows.map((r) => ({ id: r.id, email: r.email, createdAt: r.createdAt.toISOString() }));
}

/** The request, if it was made to this person's verified address and is still theirs to answer. */
async function receivedRequest(userId: string, requestId: string) {
  const [me] = await db.select({ email: users.email, verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  const [req] = await db.select().from(friendRequests).where(eq(friendRequests.id, requestId)).limit(1);
  if (!req || !me?.verifiedAt || req.email !== me.email || req.status !== "pending" || req.requesterId === userId) throw new ApiError(404, NOT_FOUND);
  if (req.expiresAt.getTime() <= Date.now() || (await eitherBlocked(userId, req.requesterId))) throw new ApiError(404, NOT_FOUND);
  return req;
}

export async function acceptFriendRequest(userId: string, requestId: string) {
  const req = await receivedRequest(userId, requestId);
  await db.transaction(async (tx) => {
    const updated = await tx
      .update(friendRequests)
      .set({ status: "accepted", respondedAt: new Date() })
      .where(and(eq(friendRequests.id, req.id), eq(friendRequests.status, "pending")))
      .returning({ id: friendRequests.id });
    if (updated.length === 0) throw new ApiError(404, NOT_FOUND);
    await befriend(tx, userId, req.requesterId, req.requesterId);
  });
}

/** Quietly: the sender keeps seeing "Sent" until it lapses. */
export async function declineFriendRequest(userId: string, requestId: string) {
  const req = await receivedRequest(userId, requestId);
  await db.update(friendRequests).set({ status: "declined", respondedAt: new Date() }).where(and(eq(friendRequests.id, req.id), eq(friendRequests.status, "pending")));
}

/** The sender takes it back. Anyone else gets the same not-found. */
export async function cancelFriendRequest(userId: string, requestId: string) {
  const updated = await db
    .update(friendRequests)
    .set({ status: "canceled", respondedAt: new Date() })
    .where(and(eq(friendRequests.id, requestId), eq(friendRequests.requesterId, userId), inArray(friendRequests.status, ["pending", "suppressed", "declined"])))
    .returning({ id: friendRequests.id });
  if (updated.length === 0) throw new ApiError(404, NOT_FOUND);
}

/**
 * Removes a friend. Shared groups and balances are untouched, the friend
 * isn't told, and being in a new group together later makes them friends
 * again (they chose that group). Hiding from suggestions is kept.
 */
export async function removeFriend(userId: string, friendId: string) {
  if (friendId === userId) throw new ApiError(404, "Not a friend");
  const [low, high] = orderPair(userId, friendId);
  const removed = await db
    .delete(friendships)
    .where(and(eq(friendships.userLowId, low), eq(friendships.userHighId, high), eq(friendships.status, "accepted")))
    .returning({ low: friendships.userLowId });
  if (removed.length === 0) throw new ApiError(404, "Not a friend");
}

/** One-sided: keeps a friend out of Recent and "Add all" defaults. The friend never knows. */
export async function setHiddenFromSuggestions(userId: string, friendId: string, hidden: boolean) {
  if (friendId === userId || (await friendshipStatus(userId, friendId)) !== "accepted") throw new ApiError(404, "Not a friend");
  await db
    .insert(friendPrefs)
    .values({ userId, friendId, hiddenFromSuggestions: hidden })
    .onConflictDoUpdate({ target: [friendPrefs.userId, friendPrefs.friendId], set: { hiddenFromSuggestions: hidden } });
}

/**
 * Whether this person has any reason to know the other exists: a friend, a
 * groupmate, or someone whose request is waiting on them. Blocking is only
 * offered for those, so the endpoint can't be aimed at arbitrary ids.
 */
async function knows(userId: string, otherId: string) {
  if ((await friendshipStatus(userId, otherId)) !== null) return true;
  const shared = await db.execute(
    sql`SELECT 1 FROM ${groupMembers} a JOIN ${groupMembers} b ON a.group_id = b.group_id WHERE a.user_id = ${userId} AND b.user_id = ${otherId} LIMIT 1`
  );
  if (shared.rows.length > 0) return true;
  return (await receivedFriendRequests(userId)).some((r) => r.userId === otherId);
}

/**
 * Blocks someone, silently. They're never told. Any friendship ends; their
 * requests and group invites to this person stop showing (to them they
 * still read as sent); this person's own open requests and invites to them
 * are withdrawn. Shared groups stay, since money in them still has to
 * settle, but neither shows up in the other's suggestions again.
 */
export async function blockUser(userId: string, targetId: string) {
  if (targetId === userId || !(await knows(userId, targetId))) throw new ApiError(404, "Not found");
  const [target] = await db.select({ email: users.email }).from(users).where(eq(users.id, targetId)).limit(1);
  const [me] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  if (!target || !me) throw new ApiError(404, "Not found");
  await db.transaction(async (tx) => {
    await tx.insert(userBlocks).values({ blockerId: userId, blockedId: targetId }).onConflictDoNothing();
    const [low, high] = orderPair(userId, targetId);
    await tx.delete(friendships).where(and(eq(friendships.userLowId, low), eq(friendships.userHighId, high)));
    const now = new Date();
    // Theirs to me: declined, which still reads "Sent" to them.
    await tx
      .update(friendRequests)
      .set({ status: "declined", respondedAt: now })
      .where(and(eq(friendRequests.requesterId, targetId), eq(friendRequests.email, me.email), eq(friendRequests.status, "pending")));
    // Mine to them: withdrawn.
    await tx
      .update(friendRequests)
      .set({ status: "canceled", respondedAt: now })
      .where(and(eq(friendRequests.requesterId, userId), eq(friendRequests.email, target.email), inArray(friendRequests.status, ["pending", "suppressed"])));
    // Their group invites to me: hidden from me; to them still "Invited".
    await tx
      .update(groupInvitations)
      .set({ status: "suppressed" })
      .where(
        and(
          eq(groupInvitations.inviterId, targetId),
          eq(groupInvitations.status, "pending"),
          or(eq(groupInvitations.inviteeUserId, userId), and(isNull(groupInvitations.inviteeUserId), eq(groupInvitations.inviteeEmail, me.email)))
        )
      );
    // My group invites to them: withdrawn.
    await tx
      .update(groupInvitations)
      .set({ status: "canceled", respondedAt: now })
      .where(
        and(
          eq(groupInvitations.inviterId, userId),
          inArray(groupInvitations.status, ["pending", "suppressed"]),
          or(eq(groupInvitations.inviteeUserId, targetId), eq(groupInvitations.inviteeEmail, target.email))
        )
      );
  });
}

export async function unblockUser(userId: string, targetId: string) {
  const removed = await db
    .delete(userBlocks)
    .where(and(eq(userBlocks.blockerId, userId), eq(userBlocks.blockedId, targetId)))
    .returning({ id: userBlocks.blockedId });
  if (removed.length === 0) throw new ApiError(404, "Not found");
}

/** Only the people this person blocked; never who blocked them. */
export async function listBlocked(userId: string) {
  const rows = await db
    .select({ id: users.id, name: users.name, createdAt: userBlocks.createdAt })
    .from(userBlocks)
    .innerJoin(users, eq(users.id, userBlocks.blockedId))
    .where(eq(userBlocks.blockerId, userId))
    .orderBy(desc(userBlocks.createdAt));
  return rows.map((r) => ({ id: r.id, name: r.name, blockedAt: r.createdAt.toISOString() }));
}

/** Pending group invites this person sent, across their groups, for the Sent list. */
export async function sentGroupInvites(userId: string) {
  const invitee = alias(users, "invitee");
  const rows = await db
    .select({
      id: groupInvitations.id,
      groupId: groups.id,
      groupName: groups.name,
      email: groupInvitations.inviteeEmail,
      inviteeUserId: groupInvitations.inviteeUserId,
      inviteeName: invitee.name,
      createdAt: groupInvitations.createdAt,
    })
    .from(groupInvitations)
    .innerJoin(groups, eq(groups.id, groupInvitations.groupId))
    .leftJoin(invitee, eq(invitee.id, groupInvitations.inviteeUserId))
    .where(
      and(
        eq(groupInvitations.inviterId, userId),
        inArray(groupInvitations.status, ["pending", "suppressed"]),
        gt(groupInvitations.expiresAt, sql`now()`),
        isNull(groups.deletedAt),
        isNull(groups.archivedAt)
      )
    )
    .orderBy(desc(groupInvitations.createdAt));
  return rows.map((r) => ({
    id: r.id,
    groupId: r.groupId,
    groupName: r.groupName,
    // A friend by name; a typed address always as typed (see loadGroupInvitations).
    label: r.inviteeUserId && r.inviteeName ? r.inviteeName : r.email,
    createdAt: r.createdAt.toISOString(),
  }));
}

/** What the Friends nav badge counts: friend requests and group invites waiting on this person. */
export async function waitingCount(userId: string, groupInvites: number) {
  return (await receivedFriendRequests(userId)).length + groupInvites;
}

