import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { hasHandleFor } from "@/lib/payment-handles";
import { canUse } from "@/lib/settlement-modes";
import { validateSettlement } from "@/lib/settlement-rules";
import { requireUserId } from "@/server/auth";
import { requireGroupMember, requireWritableGroupMember } from "@/server/authz";
import { apiHandler, ApiError } from "@/server/errors";
import { stripePaymentsEnabled } from "@/server/features";
import { groupNetBalances } from "@/server/group-integrity";
import { loadGroupSettings } from "@/server/group-settings";
import { enforceRateLimit } from "@/server/rate-limit";
import { notifyHandleReminder } from "@/server/settlement-notify";

/**
 * "Remind them": emails a member who hasn't added a way to get paid, on
 * behalf of someone who owes them. Only the person who owes them can send
 * it, only in a group that uses payment apps, and at most once a day per
 * pair, so it can't become a way to email someone repeatedly.
 */
export const POST = apiHandler(
  async (_req, ctx: RouteContext<"/api/groups/[groupId]/members/[userId]/remind">) => {
    const userId = await requireUserId();
    const { groupId, userId: toUser } = await ctx.params;
    await requireWritableGroupMember(userId, groupId);
    enforceRateLimit(`remind:${userId}`, 10, 60_000);

    const group = await loadGroupSettings(db, groupId);
    if (!canUse(group.settings, "payment_app", { stripeAvailable: stripePaymentsEnabled() })) {
      throw new ApiError(409, "This group doesn't use payment apps.");
    }
    await requireGroupMember(toUser, groupId);

    // Only someone who owes them has a reason to ask.
    const owes = validateSettlement(await groupNetBalances(groupId), userId, toUser, 1);
    if (!owes.ok) throw new ApiError(400, "You can only remind someone you owe money to.");

    const [target] = await db
      .select({
        name: users.name,
        venmoUsername: users.venmoUsername,
        cashappCashtag: users.cashappCashtag,
        phoneE164: users.phoneE164,
        zelleContact: users.zelleContact,
      })
      .from(users)
      .where(eq(users.id, toUser))
      .limit(1);
    if (!target) throw new ApiError(404, "That person isn't in this group.");
    if ((["venmo", "cashapp", "zelle"] as const).some((app) => hasHandleFor(target, app))) {
      throw new ApiError(409, `${target.name} has added a way to get paid now. Refresh to pay them.`);
    }

    // One statement decides whether a reminder goes out: it inserts, or
    // moves the time forward only if the last one is a day old. Two taps at
    // once can't both get through.
    const { rows } = await db.execute<{ group_id: string }>(sql`
      INSERT INTO handle_reminders (group_id, from_user, to_user, last_sent_at)
      VALUES (${groupId}, ${userId}, ${toUser}, now())
      ON CONFLICT (group_id, from_user, to_user) DO UPDATE SET last_sent_at = now()
      WHERE handle_reminders.last_sent_at < now() - interval '1 day'
      RETURNING group_id
    `);
    if (rows.length === 0) {
      throw new ApiError(429, `You've already reminded ${target.name} today.`);
    }

    notifyHandleReminder(groupId, userId, toUser);
    return Response.json({ ok: true });
  }
);
