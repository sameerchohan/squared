import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { listBlocked } from "@/server/friend-requests";
import { listFriends } from "@/server/friends";

/** The signed-in person's friends and the people they've blocked. Nobody else's, ever. */
export const GET = apiHandler(async () => {
  const userId = await requireUserId();
  return Response.json({ friends: await listFriends(userId), blocked: await listBlocked(userId) });
});
