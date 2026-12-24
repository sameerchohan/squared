import { requireUserId } from "@/server/auth";
import { apiHandler, ApiError } from "@/server/errors";
import { joinWithCode, LINK_UNUSABLE, previewLink } from "@/server/invite-links";
import { clientIp, enforceRateLimit } from "@/server/rate-limit";

/** Public: what the link is for, before anyone signs in. The same 404 for every unusable code. */
export const GET = apiHandler(async (req, ctx: RouteContext<"/api/join/[code]">) => {
  enforceRateLimit(`join-preview:${clientIp(req)}`, 30, 60_000);
  const { code } = await ctx.params;
  const preview = await previewLink(code);
  if (!preview) throw new ApiError(404, LINK_UNUSABLE);
  return Response.json(preview);
});

/**
 * Signed in: join the link's group. A POST, made by the join page once it
 * has loaded, never a side effect of fetching a URL.
 */
export const POST = apiHandler(async (req, ctx: RouteContext<"/api/join/[code]">) => {
  const userId = await requireUserId();
  enforceRateLimit(`join:${userId}`, 20, 60 * 60_000);
  enforceRateLimit(`join-ip:${clientIp(req)}`, 30, 60_000);
  const { code } = await ctx.params;
  return Response.json(await joinWithCode(userId, code));
});
