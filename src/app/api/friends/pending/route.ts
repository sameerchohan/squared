import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { receivedFriendRequests, sentFriendRequests, sentGroupInvites } from "@/server/friend-requests";
import { myInvitations } from "@/server/invitations";

/** What's waiting on the signed-in person, and what they're waiting on. */
export const GET = apiHandler(async () => {
  const userId = await requireUserId();
  return Response.json({
    received: { friendRequests: await receivedFriendRequests(userId), groupInvites: await myInvitations(userId) },
    sent: { friendRequests: await sentFriendRequests(userId), groupInvites: await sentGroupInvites(userId) },
  });
});
