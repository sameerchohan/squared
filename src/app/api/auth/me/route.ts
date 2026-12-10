import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { loadMe } from "@/server/group-data";

export const GET = apiHandler(async () => {
  const userId = await requireUserId();
  return Response.json({ user: await loadMe(userId) });
});
