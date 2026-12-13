import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { apiHandler } from "@/server/errors";
import { changeGroupLifecycle } from "@/server/group-lifecycle";
import { enforceRateLimit } from "@/server/rate-limit";

const bodySchema = z.strictObject({ action: z.enum(["archive", "restore"]) });

/** Moves a group to the Archived tab for everyone, or back. Creator only. */
export const POST = apiHandler(async (req, ctx: RouteContext<"/api/groups/[groupId]/archive">) => {
  const userId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireGroupMember(userId, groupId);
  enforceRateLimit(`group-lifecycle:${userId}`, 20, 60_000);
  const { action } = bodySchema.parse(await req.json());
  await changeGroupLifecycle(userId, groupId, action);
  return Response.json({ ok: true, archived: action === "archive" });
});
