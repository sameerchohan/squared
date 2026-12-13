import { and, count, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { groupMembers, groups, settlements, users } from "@/db/schema";
import { canCloseGroup } from "@/lib/group-lifecycle";
import { ApiError } from "./errors";
import { groupNetBalances } from "./group-integrity";

export type LifecycleAction = "archive" | "restore" | "delete";

/**
 * Archives, restores or deletes a group, for its creator.
 *
 * Archive and delete run under the same per-group advisory lock as starting
 * a payment, so no payment can begin between the check that everyone is
 * settled and the change. Restore needs no check: a restored group can only
 * have the balances it was archived with, which were zero.
 */
export async function changeGroupLifecycle(userId: string, groupId: string, action: LifecycleAction) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);
    const [group] = await tx
      .select({ createdBy: groups.createdBy, archivedAt: groups.archivedAt })
      .from(groups)
      .where(and(eq(groups.id, groupId), isNull(groups.deletedAt)))
      .limit(1);
    if (!group) throw new ApiError(404, "Group not found");

    if (action === "restore") {
      if (group.createdBy !== userId) throw new ApiError(403, "Only the group's creator can restore it.");
      await tx.update(groups).set({ archivedAt: null }).where(eq(groups.id, groupId));
      return;
    }
    if (action === "archive" && group.archivedAt) {
      throw new ApiError(409, "This group is already archived.");
    }

    const net = await groupNetBalances(groupId, tx);
    const [{ value: inFlight }] = await tx
      .select({ value: count() })
      .from(settlements)
      .where(
        and(
          eq(settlements.groupId, groupId),
          inArray(settlements.status, ["pending", "processing", "awaiting_confirmation"])
        )
      );
    const names = new Map(
      (
        await tx
          .select({ id: users.id, name: users.name })
          .from(groupMembers)
          .innerJoin(users, eq(users.id, groupMembers.userId))
          .where(eq(groupMembers.groupId, groupId))
      ).map((m) => [m.id, m.name])
    );
    const check = canCloseGroup({
      actorId: userId,
      createdBy: group.createdBy,
      net,
      inFlight,
      nameOf: (id) => names.get(id) ?? "Someone",
    });
    if (!check.ok) throw new ApiError(check.status, check.reason);

    await tx
      .update(groups)
      .set(action === "archive" ? { archivedAt: new Date() } : { deletedAt: new Date() })
      .where(eq(groups.id, groupId));
  });
}
