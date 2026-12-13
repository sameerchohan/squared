import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { requireGroupMember, requireWritableGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { loadGroupDetail } from "@/server/group-data";
import { changeGroupLifecycle } from "@/server/group-lifecycle";
import { enforceRateLimit } from "@/server/rate-limit";

export const GET = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);

    return Response.json(await loadGroupDetail(groupId));
  }
);

const renameSchema = z.object({ name: z.string().trim().min(1).max(100) });

export const PATCH = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireWritableGroupMember(userId, groupId);

    const [group] = await db
      .select({ createdBy: groups.createdBy })
      .from(groups)
      .where(eq(groups.id, groupId))
      .limit(1);
    if (!group) throw new ApiError(404, "Group not found");
    if (group.createdBy !== userId) {
      throw new ApiError(403, "Only the group's creator can rename it.");
    }

    const { name } = renameSchema.parse(await req.json());
    const [updated] = await db
      .update(groups)
      .set({ name })
      .where(eq(groups.id, groupId))
      .returning();

    return Response.json({ group: updated });
  }
);

/**
 * Deletes a group for everyone. Creator only, and only once everyone is
 * settled up with no payment in flight. Soft: the row stays, marked deleted,
 * because its settlements are money records that must survive (they never
 * cascade); every route then answers 404 for it, as if it had never existed.
 */
export const DELETE = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);
    enforceRateLimit(`group-lifecycle:${userId}`, 20, 60_000);
    await changeGroupLifecycle(userId, groupId, "delete");
    return Response.json({ ok: true });
  }
);
