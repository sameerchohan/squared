import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { cancelInvitation } from "@/server/invitations";

/** Cancel: the group's creator or whoever sent it; anyone else gets 404. */
export const DELETE = apiHandler(async (_req, ctx: RouteContext<"/api/invitations/[invitationId]">) => {
  const userId = await requireUserId();
  const { invitationId } = await ctx.params;
  await cancelInvitation(userId, invitationId);
  return Response.json({ ok: true });
});
