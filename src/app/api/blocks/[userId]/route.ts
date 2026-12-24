import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { ApiError, apiHandler } from "@/server/errors";
import { unblockUser } from "@/server/friend-requests";

export const DELETE = apiHandler(async (_req, ctx: RouteContext<"/api/blocks/[userId]">) => {
  const userId = await requireUserId();
  const parsed = z.uuid().safeParse((await ctx.params).userId);
  if (!parsed.success) throw new ApiError(404, "Not found");
  await unblockUser(userId, parsed.data);
  return Response.json({ ok: true });
});
