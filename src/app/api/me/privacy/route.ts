import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";

const bodySchema = z.strictObject({ invitePrivacy: z.enum(["anyone", "friends_only"]) });

/** Who can invite the signed-in person to groups. Enforced silently when someone invites them. */
export const PATCH = apiHandler(async (req) => {
  const userId = await requireUserId();
  const { invitePrivacy } = bodySchema.parse(await req.json());
  await db.update(users).set({ invitePrivacy }).where(eq(users.id, userId));
  return Response.json({ invitePrivacy });
});
