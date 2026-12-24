import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { groupMembers, groups, users } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { requireWritableGroupMember } from "@/server/authz";
import { ApiError, apiHandler } from "@/server/errors";

const bodySchema = z.strictObject({ userId: z.uuid() });

/**
 * The owner hands the group to another member. They become a regular
 * member; the new owner can rename it, change how it settles up, manage
 * the invite link, remove members, and archive or delete it.
 */
export const POST = apiHandler(async (req, ctx: RouteContext<"/api/groups/[groupId]/owner">) => {
  const actorId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireWritableGroupMember(actorId, groupId);
  const { userId } = bodySchema.parse(await req.json());

  const name = await db.transaction(async (tx) => {
    // The same per-group lock leaving takes, so a handover can't cross a
    // member leaving at the same moment.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);
    const [group] = await tx.select({ createdBy: groups.createdBy }).from(groups).where(eq(groups.id, groupId)).limit(1);
    if (!group) throw new ApiError(404, "Group not found");
    if (group.createdBy !== actorId) throw new ApiError(403, "Only the group's owner can hand it over.");
    if (userId === actorId) throw new ApiError(400, "You already own this group.");
    const [target] = await tx
      .select({ name: users.name })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))
      .limit(1);
    if (!target) throw new ApiError(404, "That person isn't in this group.");
    await tx.update(groups).set({ createdBy: userId }).where(eq(groups.id, groupId));
    return target.name;
  });
  return Response.json({ ok: true, owner: { id: userId, name } });
});
