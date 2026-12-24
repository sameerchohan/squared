import { redirect } from "next/navigation";
import { getSessionUserId } from "@/server/auth";
import { listBlocked, receivedFriendRequests, sentFriendRequests, sentGroupInvites } from "@/server/friend-requests";
import { listFriends } from "@/server/friends";
import { loadFeatures, loadMe } from "@/server/group-data";
import { myInvitations } from "@/server/invitations";
import { FriendsView } from "./friends-view";

/** The signed-in person's friends, and what's waiting on them or on others. Theirs only. */
export default async function FriendsPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const userId = await getSessionUserId();
  if (!userId) redirect("/login");
  const me = await loadMe(userId).catch(() => null);
  if (!me) redirect("/login");

  const [friends, blocked, receivedRequests, groupInvites, sentRequests, sentInvites] = await Promise.all([
    listFriends(userId),
    listBlocked(userId),
    receivedFriendRequests(userId),
    myInvitations(userId),
    sentFriendRequests(userId),
    sentGroupInvites(userId),
  ]);
  const { tab } = await searchParams;
  return (
    <FriendsView
      me={me}
      features={loadFeatures()}
      initialTab={tab === "pending" ? "pending" : "friends"}
      initial={{
        friends,
        blocked,
        received: { friendRequests: receivedRequests, groupInvites },
        sent: { friendRequests: sentRequests, groupInvites: sentInvites },
      }}
    />
  );
}
