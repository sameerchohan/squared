import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { apiHandler } from "@/server/errors";
import { suggestions } from "@/server/friends";

const querySchema = z.object({ groupId: z.uuid().nullable() });

/** The add-people sheet's lists, from the signed-in person's own groups and friends only. */
export const GET = apiHandler(async (req) => {
  const userId = await requireUserId();
  const { groupId } = querySchema.parse({ groupId: new URL(req.url).searchParams.get("groupId") });
  if (groupId) await requireGroupMember(userId, groupId);
  return Response.json(await suggestions(userId, groupId));
});
