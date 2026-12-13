import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { groups, settlements, users, type PaymentApp } from "@/db/schema";
import { APP_NAMES } from "@/lib/payment-handles";
import { buildHandoffOptions } from "@/lib/payment-links";
import { requireUserId } from "@/server/auth";
import { requireGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { enforceRateLimit } from "@/server/rate-limit";

/**
 * Builds the hand-off again for a payment the payer has already started:
 * "I closed the Venmo tab, open it again". Only the payer gets it, and only
 * while the payment is waiting for confirmation, because it carries the
 * payee's handle. It's rebuilt from the payee's current handles, so a
 * corrected username takes effect.
 */
export const GET = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]/settlements/[settlementId]/handoff">) => {
    const userId = await requireUserId();
    const { groupId, settlementId } = await ctx.params;
    await requireGroupMember(userId, groupId);
    enforceRateLimit(`handoff:${userId}`, 30, 60_000);

    const [row] = await db
      .select({
        fromUser: settlements.fromUser,
        status: settlements.status,
        method: settlements.method,
        paymentApp: settlements.paymentApp,
        amountCents: settlements.amountCents,
        groupName: groups.name,
        payeeName: users.name,
        venmoUsername: users.venmoUsername,
        cashappCashtag: users.cashappCashtag,
        phoneE164: users.phoneE164,
        zelleContact: users.zelleContact,
        preferredPaymentApp: users.preferredPaymentApp,
      })
      .from(settlements)
      .innerJoin(groups, eq(groups.id, settlements.groupId))
      .innerJoin(users, eq(users.id, settlements.toUser))
      .where(and(eq(settlements.id, settlementId), eq(settlements.groupId, groupId)))
      .limit(1);
    if (!row) throw new ApiError(404, "Payment not found");
    if (row.fromUser !== userId) {
      throw new ApiError(403, "Only the person paying can open this payment.");
    }
    if (row.method !== "payment_app" || !row.paymentApp || row.status !== "awaiting_confirmation") {
      throw new ApiError(409, "This payment isn't waiting to be sent any more.");
    }

    const app = row.paymentApp as PaymentApp;
    const handoff = buildHandoffOptions({
      recipient: row,
      amountCents: row.amountCents,
      groupName: row.groupName,
    }).find((option) => option.app === app);
    if (!handoff) {
      throw new ApiError(
        409,
        `${row.payeeName} has removed ${APP_NAMES[app]} since you started. Cancel this payment and pay another way.`
      );
    }
    return Response.json({ settlementId, handoff });
  }
);
