import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { ApiError, apiHandler } from "@/server/errors";
import { declineFriendRequest } from "@/server/friend-requests";
import { enforceRateLimit } from "@/server/rate-limit";

export const POST = apiHandler(async (_req, ctx: RouteContext<"/api/friends/requests/[requestId]/decline">) => {
  const userId = await requireUserId();
  enforceRateLimit(`friend-respond:${userId}`, 30, 60_000);
  const parsed = z.uuid().safeParse((await ctx.params).requestId);
  if (!parsed.success) throw new ApiError(404, "This request is no longer available.");
  await declineFriendRequest(userId, parsed.data);
  return Response.json({ ok: true });
});
