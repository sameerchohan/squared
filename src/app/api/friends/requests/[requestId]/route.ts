import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { ApiError, apiHandler } from "@/server/errors";
import { cancelFriendRequest } from "@/server/friend-requests";

/** The sender takes a request back. */
export const DELETE = apiHandler(async (_req, ctx: RouteContext<"/api/friends/requests/[requestId]">) => {
  const userId = await requireUserId();
  const parsed = z.uuid().safeParse((await ctx.params).requestId);
  if (!parsed.success) throw new ApiError(404, "This request is no longer available.");
  await cancelFriendRequest(userId, parsed.data);
  return Response.json({ ok: true });
});
