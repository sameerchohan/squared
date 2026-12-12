import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { MAX_AMOUNT_CENTS } from "@/lib/format";
import { buildVenmoRequestLink } from "@/lib/payment-links";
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
  fromUser: z.uuid(),
  amountCents: z.coerce.number().int().positive().max(MAX_AMOUNT_CENTS),
});

/**
 * The payee's side of a payment-app group: a Venmo request to someone who
 * owes them. Records nothing; when the payer pays, it's confirmed the usual
 * way. Only for a debt that actually exists, at most its size, so this can't
 * be used to look up anyone's Venmo username: the caller has to be owed
 * money by that person in this group.
 */
export const GET = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]/request-link">) => {
    const userId = await requireUserId();
    const { groupId } = await ctx.params;
    await requireGroupMember(userId, groupId);
    enforceRateLimit(`request-link:${userId}`, 20, 60_000);

    const url = new URL(req.url);
    const { fromUser, amountCents } = querySchema.parse({
      fromUser: url.searchParams.get("fromUser"),
      amountCents: url.searchParams.get("amountCents"),
    });

    const group = await loadGroupSettings(db, groupId);
    if (!canUse(group.settings, "payment_app", { stripeAvailable: stripePaymentsEnabled() })) {
      throw new ApiError(409, "This group doesn't use payment apps.");
    }
    await requireGroupMember(fromUser, groupId);

    // Read in the other direction: fromUser pays the caller.
    const check = validateSettlement(await groupNetBalances(groupId), fromUser, userId, amountCents);
    if (!check.ok) throw new ApiError(400, "They don't owe you that much in this group.");

    const [payer] = await db
      .select({ name: users.name, venmoUsername: users.venmoUsername })
      .from(users)
      .where(eq(users.id, fromUser))
      .limit(1);
    const link = buildVenmoRequestLink({
      payerVenmoUsername: payer?.venmoUsername ?? null,
      amountCents,
      groupName: group.name,
    });
    if (!link) {
      throw new ApiError(409, `${payer?.name ?? "That member"} hasn't added a Venmo username, so there's no one to send a request to.`);
    }
    return Response.json({ url: link });
  }
);
