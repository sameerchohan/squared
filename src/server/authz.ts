import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { groupMembers, groups } from "@/db/schema";
import { ApiError } from "./errors";

/**
 * Every group-scoped route goes through this: a user can only see or act on
 * a group they belong to. Non-members get a 404 rather than a 403 so the
 * existence of other people's groups isn't leaked. A deleted group is gone
 * for everyone, so it answers the same 404, whoever asks.
 */
export async function requireGroupMember(
  userId: string,
  groupId: string
): Promise<{ archived: boolean }> {
  const [membership] = await db
    .select({ archivedAt: groups.archivedAt })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .where(
      and(
        eq(groupMembers.groupId, groupId),
        eq(groupMembers.userId, userId),
        isNull(groups.deletedAt)
      )
    )
    .limit(1);

  if (!membership) {
    throw new ApiError(404, "Group not found");
  }
  return { archived: membership.archivedAt !== null };
}

/**
 * For routes that change a group. An archived group is kept for reference
 * and is read-only, so anything that would add, edit, pay or remove is
 * refused until its creator restores it.
 */
export async function requireWritableGroupMember(userId: string, groupId: string): Promise<void> {
  const { archived } = await requireGroupMember(userId, groupId);
  if (archived) {
    throw new ApiError(409, "This group is archived, so it's read-only. Its creator can restore it to make changes.");
  }
}
