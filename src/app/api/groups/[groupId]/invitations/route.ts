import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { requireWritableGroupMember } from "@/server/authz";
import { apiHandler } from "@/server/errors";
import { MAX_INVITES_PER_SUBMIT, sendInvitations } from "@/server/invitations";

const bodySchema = z.strictObject({
  userIds: z.array(z.uuid()).max(MAX_INVITES_PER_SUBMIT).default([]),
  emails: z.array(z.email().max(254)).max(MAX_INVITES_PER_SUBMIT).default([]),
});

/**
 * Any member invites friends or email addresses. Shown to them in the app,
 * never emailed. The answer is counts only, the same whether an address has
 * an account or not.
 */
export const POST = apiHandler(async (req, ctx: RouteContext<"/api/groups/[groupId]/invitations">) => {
  const userId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireWritableGroupMember(userId, groupId);
  const body = bodySchema.parse(await req.json());
  return Response.json(await sendInvitations(userId, groupId, body), { status: 201 });
});
