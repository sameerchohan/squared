import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { groupMembers, settlements, users } from "@/db/schema";
import { formatCents, MAX_AMOUNT_CENTS } from "@/lib/format";
import { requireUserId } from "@/server/auth";
import { requireWritableGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { groupNetBalances } from "@/server/group-integrity";
import { loadGroupSettings } from "@/server/group-settings";
import { enforceRateLimit } from "@/server/rate-limit";

const bodySchema = z.strictObject({
  fromUser: z.uuid(),
  amountCents: z.number().int().positive().max(MAX_AMOUNT_CENTS),
});

/**
 * The person who was paid records it: "Sam paid me $20" when Sam paid some
 * other way and never marked it. Allowed in every group whatever its
 * settle-up method, since the money moved outside the app anyway. It counts
 * at once, because the one saying it arrived is the one it arrived to, and
 * it can only lower what they're owed. Capped at what the payer owes and
 * what the recorder is owed, checked under the group's lock like any other
 * payment, so two at once can't overpay.
 */
export const POST = apiHandler(async (req, ctx: RouteContext<"/api/groups/[groupId]/settlements/received">) => {
  const userId = await requireUserId();
  const { groupId } = await ctx.params;
  await requireWritableGroupMember(userId, groupId);
  enforceRateLimit(`settle:${userId}`, 10, 60_000);
  const { fromUser, amountCents } = bodySchema.parse(await req.json());
  if (fromUser === userId) throw new ApiError(400, "Pick who paid you.");

  const created = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);
    const group = await loadGroupSettings(tx, groupId);
    if (group.archivedAt) {
      throw new ApiError(409, "This group is archived, so it's read-only. Its owner can restore it to make changes.");
    }
    const [payer] = await tx
      .select({ name: users.name })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, fromUser)))
      .limit(1);
    if (!payer) throw new ApiError(404, "That person isn't in this group.");

    const net = await groupNetBalances(groupId, tx);
    const theyOwe = -(net.get(fromUser) ?? 0);
    const owedToMe = net.get(userId) ?? 0;
    if (owedToMe <= 0) throw new ApiError(400, "You're not owed anything in this group.");
    if (theyOwe <= 0) throw new ApiError(400, `${payer.name} doesn't owe anything in this group.`);
    const max = Math.min(theyOwe, owedToMe);
    if (amountCents > max) {
      throw new ApiError(400, `That's more than ${payer.name} owes you here (up to ${formatCents(max)}).`);
    }

    const [row] = await tx
      .insert(settlements)
      .values({ groupId, fromUser, toUser: userId, amountCents, method: "received", status: "succeeded" })
      .returning({ id: settlements.id });
    return row;
  });

  return Response.json({ settlementId: created.id }, { status: 201 });
});
