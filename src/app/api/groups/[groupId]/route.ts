import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { loadGroupDetail } from "@/server/group-data";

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
    await requireGroupMember(userId, groupId);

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
