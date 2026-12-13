import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { MAX_AMOUNT_CENTS } from "@/lib/format";
import { buildHandoffOptions } from "@/lib/payment-links";
import { canUse } from "@/lib/settlement-modes";
import { validateSettlement } from "@/lib/settlement-rules";
import { requireUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { stripePaymentsEnabled } from "@/server/features";
import { groupNetBalances } from "@/server/group-integrity";
import { loadGroupSettings } from "@/server/group-settings";
import { enforceRateLimit } from "@/server/rate-limit";

const querySchema = z.object({
  toUser: z.uuid(),
  amountCents: z.coerce.number().int().positive().max(MAX_AMOUNT_CENTS),
});

/**
 * The ways to pay someone you owe, before anything is recorded: what the pay
 * dialog shows, including the Zelle contact to copy before you send it.
 *
 * Handles are personal, so this answers only the person who owes the
 * recipient, in a group that uses payment apps, for at most what they owe:
 * the same conditions as starting the payment itself. Nothing is written.
 */
export const GET = apiHandler(async (req, ctx: RouteContext<"/api/groups/[groupId]/pay-options">) => {
  const userId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireGroupMember(userId, groupId);
  enforceRateLimit(`pay-options:${userId}`, 30, 60_000);

  const url = new URL(req.url);
  const { toUser, amountCents } = querySchema.parse({
    toUser: url.searchParams.get("toUser"),
    amountCents: url.searchParams.get("amountCents"),
  });

  const group = await loadGroupSettings(db, groupId);
  if (!canUse(group.settings, "payment_app", { stripeAvailable: stripePaymentsEnabled() })) {
    throw new ApiError(409, "This group doesn't use payment apps.");
  }
  await requireGroupMember(toUser, groupId);
  const check = validateSettlement(await groupNetBalances(groupId), userId, toUser, amountCents);
  if (!check.ok) throw new ApiError(400, check.reason);

  const [recipient] = await db
    .select({
      venmoUsername: users.venmoUsername,
      cashappCashtag: users.cashappCashtag,
      phoneE164: users.phoneE164,
      zelleContact: users.zelleContact,
      preferredPaymentApp: users.preferredPaymentApp,
    })
    .from(users)
    .where(eq(users.id, toUser))
    .limit(1);
  return Response.json({
    options: buildHandoffOptions({ recipient: recipient!, amountCents, groupName: group.name }),
  });
});
