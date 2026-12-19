import { and, count, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { type DbTransaction } from "@/db";
import { expenseShares, expenses, friendships, groupInvitations, groupMembers, groups, userBlocks, users } from "@/db/schema";
import { orderPair } from "@/lib/social";
import { ApiError } from "./errors";

export const GROUP_SIZE_LIMIT = 50;

/**
 * Adds someone to a group: the one place membership is granted, whether by
 * an invite link or an accepted invitation. Must run inside a transaction;
 * takes the group's advisory lock, the same one payments and archiving take,
 * so it can't interleave with either.
 *
 * Joining makes the person friends with every current member (the point of
 * quick add), except anyone either of them has blocked, and settles any
 * invitation they had to this group as accepted.
 */
export async function joinGroupInTx(
  tx: DbTransaction,
  userId: string,
  groupId: string
): Promise<{ alreadyMember: boolean; groupName: string }> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);

  const [group] = await tx
    .select({ name: groups.name, archivedAt: groups.archivedAt })
    .from(groups)
    .where(and(eq(groups.id, groupId), isNull(groups.deletedAt)))
    .limit(1);
  if (!group) throw new ApiError(404, "This group is no longer active.");
  if (group.archivedAt) throw new ApiError(409, "This group has been archived, so it isn't taking new members.");

  const [existing] = await tx
    .select({ userId: groupMembers.userId })
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
    .limit(1);
  if (existing) return { alreadyMember: true, groupName: group.name };

  const [me] = await tx.select({ email: users.email, verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (!me) throw new ApiError(401, "Not signed in");

  // Members plus everyone still invited, not counting this person's own
  // invite, which is about to become their membership.
  const [{ value: members }] = await tx.select({ value: count() }).from(groupMembers).where(eq(groupMembers.groupId, groupId));
  const [{ value: invited }] = await tx
    .select({ value: count() })
    .from(groupInvitations)
    .where(
      and(
        eq(groupInvitations.groupId, groupId),
        eq(groupInvitations.status, "pending"),
        sql`${groupInvitations.expiresAt} > now()`,
        sql`${groupInvitations.inviteeEmail} <> ${me.email}`,
        or(isNull(groupInvitations.inviteeUserId), ne(groupInvitations.inviteeUserId, userId))
      )
    );
  if (members + invited >= GROUP_SIZE_LIMIT) throw new ApiError(409, "This group is full.");

  await tx.insert(groupMembers).values({ groupId, userId });

  // Their invitation, if they had one, is now answered. A typed-email invite
  // counts as theirs only if they've proven they own that address.
  await tx
    .update(groupInvitations)
    .set({ status: "accepted", respondedAt: new Date(), inviteeUserId: userId })
    .where(
      and(
        eq(groupInvitations.groupId, groupId),
        eq(groupInvitations.status, "pending"),
        me.verifiedAt
          ? or(eq(groupInvitations.inviteeUserId, userId), eq(groupInvitations.inviteeEmail, me.email))
          : eq(groupInvitations.inviteeUserId, userId)
      )
    );

  // Any expense they were put in while invited is theirs now, even if that
  // invite lapsed or was declined before they came in another way (a link):
  // a member's share always counts.
  await tx
    .update(expenseShares)
    .set({ invitationId: null })
    .where(and(eq(expenseShares.userId, userId), inArray(expenseShares.expenseId, tx.select({ id: expenses.id }).from(expenses).where(eq(expenses.groupId, groupId)))));

  await befriendGroupmates(tx, userId, groupId);
  return { alreadyMember: false, groupName: group.name };
}

/** Friends with every other member of the group, unless either has blocked the other. */
async function befriendGroupmates(tx: DbTransaction, userId: string, groupId: string) {
  const others = (
    await tx
      .select({ id: groupMembers.userId })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), ne(groupMembers.userId, userId)))
  ).map((r) => r.id);
  if (others.length === 0) return;

  const blocked = new Set(
    (
      await tx
        .select({ blocker: userBlocks.blockerId, blocked: userBlocks.blockedId })
        .from(userBlocks)
        .where(
          or(
            and(eq(userBlocks.blockerId, userId), inArray(userBlocks.blockedId, others)),
            and(eq(userBlocks.blockedId, userId), inArray(userBlocks.blockerId, others))
          )
        )
    ).map((r) => (r.blocker === userId ? r.blocked : r.blocker))
  );

  const pairs = others.filter((id) => !blocked.has(id)).map((id) => orderPair(userId, id));
  if (pairs.length === 0) return;
  const now = new Date();
  await tx
    .insert(friendships)
    .values(pairs.map(([low, high]) => ({ userLowId: low, userHighId: high, status: "accepted", source: "shared_group", acceptedAt: now, lastInteractionAt: now })))
    .onConflictDoUpdate({
      target: [friendships.userLowId, friendships.userHighId],
      // Already friends: just fresher. A pending request between them is
      // settled by being in a group together.
      set: {
        status: "accepted",
        acceptedAt: sql`coalesce(${friendships.acceptedAt}, now())`,
        lastInteractionAt: now,
      },
    });
}
