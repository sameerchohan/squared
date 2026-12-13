import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { settlements } from "@/db/schema";
import { DECLINE_REASON_MAX, transitionSettlement } from "@/lib/settlement-rules";
import { requireUserId } from "@/server/auth";
import { requireWritableGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { loadGroupOverview } from "@/server/group-data";
import { enforceRateLimit } from "@/server/rate-limit";
import { notifyPaymentDeclined } from "@/server/settlement-notify";

const resolveSchema = z.strictObject({
  action: z.enum(["confirm", "decline", "cancel"]),
  // Counted again by the rule, in characters rather than UTF-16 units; this
  // only stops an absurd body before it's parsed further.
  reason: z.string().max(DECLINE_REASON_MAX * 4).nullable().optional(),
});

const STATUS_FOR_CODE = { forbidden: 403, conflict: 409, invalid: 400 } as const;

/**
 * The payee confirms or declines a payment-app payment; the payer cancels it.
 *
 * Runs under the group's advisory lock with the row locked FOR UPDATE, so a
 * confirm and a cancel arriving together are applied one after the other:
 * the second sees the first's result and is refused, rather than both
 * succeeding. Returns the refreshed group so the page updates in one round
 * trip.
 */
export const POST = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]/settlements/[settlementId]/resolve">) => {
    const userId = await requireUserId();
    const { groupId, settlementId } = await ctx.params;
    await requireWritableGroupMember(userId, groupId);
    enforceRateLimit(`resolve:${userId}`, 20, 60_000);

    const body = resolveSchema.parse(await req.json());
    const action =
      body.action === "decline" ? { type: "decline" as const, reason: body.reason ?? null } : { type: body.action };

    const status = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);
      const [row] = await tx
        .select({
          status: settlements.status,
          method: settlements.method,
          fromUser: settlements.fromUser,
          toUser: settlements.toUser,
        })
        .from(settlements)
        .where(and(eq(settlements.id, settlementId), eq(settlements.groupId, groupId)))
        .for("update")
        .limit(1);
      if (!row) throw new ApiError(404, "Payment not found");

      const result = transitionSettlement(row, userId, action);
      if (!result.ok) throw new ApiError(STATUS_FOR_CODE[result.code], result.reason);

      await tx
        .update(settlements)
        .set({
          status: result.value.status,
          declineReason: result.value.declineReason,
          resolvedBy: userId,
          resolvedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(settlements.id, settlementId));
      return result.value.status;
    });

    if (status === "declined") notifyPaymentDeclined(settlementId);

    return Response.json(await loadGroupOverview(userId, groupId));
  }
);
