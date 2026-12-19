import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { acceptInvitation } from "@/server/invitations";
import { enforceRateLimit } from "@/server/rate-limit";

export const POST = apiHandler(async (_req, ctx: RouteContext<"/api/invitations/[invitationId]/accept">) => {
  const userId = await requireUserId();
  enforceRateLimit(`invite-respond:${userId}`, 30, 60_000);
  const { invitationId } = await ctx.params;
  return Response.json(await acceptInvitation(userId, invitationId));
});
