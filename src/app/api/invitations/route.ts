import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { myInvitations } from "@/server/invitations";

/** Invitations waiting on the signed-in person. Nobody else's, ever. */
export const GET = apiHandler(async () => {
  const userId = await requireUserId();
  return Response.json({ invitations: await myInvitations(userId) });
});
