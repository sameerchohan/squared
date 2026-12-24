import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { ApiError, apiHandler } from "@/server/errors";
import { removeFriend, setHiddenFromSuggestions } from "@/server/friend-requests";

async function friendIdFrom(ctx: RouteContext<"/api/friends/[friendId]">) {
  const parsed = z.uuid().safeParse((await ctx.params).friendId);
  if (!parsed.success) throw new ApiError(404, "Not a friend");
  return parsed.data;
}

const patchSchema = z.strictObject({ hiddenFromSuggestions: z.boolean() });

/** Hide or unhide a friend from suggestions. Private to the signed-in person. */
export const PATCH = apiHandler(async (req, ctx: RouteContext<"/api/friends/[friendId]">) => {
  const userId = await requireUserId();
  const friendId = await friendIdFrom(ctx);
  const { hiddenFromSuggestions } = patchSchema.parse(await req.json());
  await setHiddenFromSuggestions(userId, friendId, hiddenFromSuggestions);
  return Response.json({ ok: true });
});

/** Remove a friend. Shared groups and balances stay as they are; they aren't told. */
export const DELETE = apiHandler(async (_req, ctx: RouteContext<"/api/friends/[friendId]">) => {
  const userId = await requireUserId();
  await removeFriend(userId, await friendIdFrom(ctx));
  return Response.json({ ok: true });
});
