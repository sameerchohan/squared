import { z } from "zod";
import { requireUserId } from "@/server/auth";
import { apiHandler } from "@/server/errors";
import { sendFriendRequest } from "@/server/friend-requests";

// Trimmed first: a pasted address often carries a space.
const bodySchema = z.strictObject({ email: z.string().trim().max(254).pipe(z.email()) });

/**
 * Asks whoever has this address to be friends. Always 202 with the same
 * body, so it can't be used to find out whether an address has an account.
 */
export const POST = apiHandler(async (req) => {
  const userId = await requireUserId();
  const { email } = bodySchema.parse(await req.json());
  await sendFriendRequest(userId, email);
  return Response.json({ ok: true }, { status: 202 });
});
