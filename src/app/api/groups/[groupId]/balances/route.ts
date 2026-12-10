import { requireUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { apiHandler } from "@/server/errors";
import { loadBalances } from "@/server/group-data";

export const GET = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]/balances">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);
    return Response.json(await loadBalances(groupId));
  }
);
