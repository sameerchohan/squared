import { and, count, eq, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { expenses, groupMembers, groups, settlements, users } from "@/db/schema";
import { formatCents } from "@/lib/format";
import { canRemoveMember, PENDING_CONFIRMATION_REASON, PICK_NEW_OWNER_REASON } from "@/lib/membership-rules";
import { requireUserId } from "@/server/auth";
import { requireWritableGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { groupNetBalances } from "@/server/group-integrity";

/**
 * Removes a member, or leaves the group when removing yourself.
 *
 * Three guards, all about not destroying history: a member carrying a
 * balance can't be removed, because their debt would vanish along with them;
 * nor can one with a payment-app settlement still waiting for the payee to
 * confirm it, because nobody would be left to confirm or decline it; and a
 * member who appears on any expense can't be removed either, since the
 * foreign key from expenses.paid_by would orphan the record.
 *
 * The owner leaving others behind names who takes over (`newOwnerId` in the
 * body), and the handover happens in the same transaction, so a group is
 * never without an owner. The last member leaving archives the group.
 *
 * The checks and the delete run in one transaction under the same per-group
 * advisory lock that settlement creation takes. Without it, a payment could
 * be recorded between the check and the delete, against someone who is no
 * longer in the group.
 */
const bodySchema = z.strictObject({ newOwnerId: z.uuid().optional() });

export const DELETE = apiHandler(
  async (req, ctx: RouteContext<"/api/groups/[groupId]/members/[userId]">) => {
    const actorId = await requireUserId();
    const { groupId, userId } = await ctx.params;
    await requireWritableGroupMember(actorId, groupId);
    const text = await req.text();
    const { newOwnerId } = bodySchema.parse(text ? JSON.parse(text) : {});

    const leavingSelf = actorId === userId;

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);

      const [group] = await tx
        .select({ createdBy: groups.createdBy })
        .from(groups)
        .where(eq(groups.id, groupId))
        .limit(1);
      if (!group) throw new ApiError(404, "Group not found");

      const [membership] = await tx
        .select({ userId: groupMembers.userId })
        .from(groupMembers)
        .where(
          and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId))
        )
        .limit(1);
      if (!membership) throw new ApiError(404, "That person isn't in this group.");

      // One after another, not Promise.all: a transaction is one connection,
      // and pg is retiring concurrent queries on a single client.
      const [{ value: memberCount }] = await tx
        .select({ value: count() })
        .from(groupMembers)
        .where(eq(groupMembers.groupId, groupId));
      const [{ value: paidCount }] = await tx
        .select({ value: count() })
        .from(expenses)
        .where(and(eq(expenses.groupId, groupId), eq(expenses.paidBy, userId)));
      const net = await groupNetBalances(groupId, tx);
      const [pending] = await tx
        .select({ fromUser: settlements.fromUser, toUser: settlements.toUser })
        .from(settlements)
        .where(
          and(
            eq(settlements.groupId, groupId),
            eq(settlements.status, "awaiting_confirmation"),
            or(eq(settlements.fromUser, userId), eq(settlements.toUser, userId))
          )
        )
        .limit(1);

      const [newOwner] = newOwnerId
        ? await tx
            .select({ userId: groupMembers.userId })
            .from(groupMembers)
            .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, newOwnerId)))
            .limit(1)
        : [];

      const balance = net.get(userId) ?? 0;
      const check = canRemoveMember({
        newOwnerId: newOwnerId ?? null,
        newOwnerIsMember: newOwner !== undefined,
        actorId,
        targetId: userId,
        groupCreatedBy: group.createdBy,
        targetNetCents: balance,
        targetPaidExpenseCount: paidCount,
        memberCount,
        targetHasPendingConfirmation: pending !== undefined,
      });

      if (!check.ok) {
        // Permission is answered first: someone who may not remove members at
        // all should be told that, not told to settle a balance first.
        if (check.reason.startsWith("Only the group's owner")) {
          throw new ApiError(403, check.reason);
        }
        // The shared rule decides; the rest only makes the message specific.
        const nameOf = async (id: string) => {
          const [person] = await tx
            .select({ name: users.name })
            .from(users)
            .where(eq(users.id, id))
            .limit(1);
          return person?.name ?? "another member";
        };

        if (check.reason === PENDING_CONFIRMATION_REASON && pending) {
          const otherId = pending.fromUser === userId ? pending.toUser : pending.fromUser;
          const other = otherId === actorId ? "you" : await nameOf(otherId);
          throw new ApiError(
            409,
            leavingSelf
              ? `Resolve the pending payment with ${other} first.`
              : `${await nameOf(userId)} has a payment with ${other} waiting for confirmation. Resolve it first.`
          );
        }
        if (balance !== 0) {
          const who = leavingSelf ? "You" : await nameOf(userId);
          const verb = leavingSelf
            ? balance > 0
              ? "are owed"
              : "owe"
            : balance > 0
              ? "is owed"
              : "owes";
          throw new ApiError(
            409,
            `${who} ${verb} ${formatCents(Math.abs(balance))} in this group. Settle up first.`
          );
        }
        if (check.reason === PICK_NEW_OWNER_REASON) throw new ApiError(400, check.reason);
        throw new ApiError(409, check.reason);
      }

      if (leavingSelf && group.createdBy === userId && newOwnerId && !check.archive) {
        await tx.update(groups).set({ createdBy: newOwnerId }).where(eq(groups.id, groupId));
      }
      if (check.archive) {
        await tx.update(groups).set({ archivedAt: new Date() }).where(eq(groups.id, groupId));
      }

      await tx
        .delete(groupMembers)
        .where(
          and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId))
        );
    });

    return Response.json({ ok: true, left: leavingSelf });
  }
);
