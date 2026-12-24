import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { blockUser } from "@/server/friend-requests";
import { enforceRateLimit } from "@/server/rate-limit";

const bodySchema = z.strictObject({ userId: z.uuid() });

/** Block someone you know (a friend, a groupmate, or someone who asked to be friends). Silent. */
export const POST = apiHandler(async (req) => {
  const userId = await requireUserId();
  enforceRateLimit(`block:${userId}`, 30, 60_000);
  const { userId: targetId } = bodySchema.parse(await req.json());
  await blockUser(userId, targetId);
  return Response.json({ ok: true });
});
