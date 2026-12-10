import { requireUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { apiHandler } from "@/server/errors";
import { loadGroupOverview } from "@/server/group-data";

/**
 * Everything the group page shows, in one request. The page used to make
 * seven, each its own function invocation paying for its own session check,
 * membership check and (on a cold instance) its own database connection, and
 * it repeated all seven after every change. One request means one of each,
 * with the reads running concurrently on the server.
 */
export const GET = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]/overview">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);
    return Response.json(await loadGroupOverview(userId, groupId));
  }
);
