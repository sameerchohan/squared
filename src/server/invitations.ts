import { and, count, desc, eq, gt, inArray, isNull, notInArray, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { friendships, groupInvitations, groupMembers, groups, userBlocks, users } from "@/db/schema";
import { effectiveOptions, type SettlementOption } from "@/lib/settlement-modes";
import { INVITATION_TTL_DAYS, normalizeEmail, orderPair } from "@/lib/social";
import { ApiError } from "./errors";
import { stripePaymentsEnabled } from "./features";
import { GROUP_SIZE_LIMIT, joinGroupInTx } from "./group-join";
import { shortName } from "./invite-links";

export const MAX_INVITES_PER_SUBMIT = 25;
const HOURLY_LIMIT = 50;
const DAILY_LIMIT = 200;

/** The one message for anything about an invitation that isn't the caller's to see. */
const NOT_FOUND = "This invite is no longer available.";

async function areFriends(a: string, b: string) {
  const [low, high] = orderPair(a, b);
  const [row] = await db
    .select({ status: friendships.status })
    .from(friendships)
    .where(and(eq(friendships.userLowId, low), eq(friendships.userHighId, high)))
    .limit(1);
  return row?.status === "accepted";
}

async function eitherBlocked(a: string, b: string) {
  const [row] = await db
    .select({ x: userBlocks.blockerId })
    .from(userBlocks)
    .where(or(and(eq(userBlocks.blockerId, a), eq(userBlocks.blockedId, b)), and(eq(userBlocks.blockerId, b), eq(userBlocks.blockedId, a))))
    .limit(1);
  return Boolean(row);
}

/**
 * Invites friends (by id) and anyone else (by email) to a group.
 *
 * The answer is counts only, the same whether or not an address belongs to
 * someone on Squared, so this can't be used to find out who has an account.
 * Friends must really be the inviter's friends; ids that aren't are ignored.
 * An invite the person wouldn't accept from the inviter (they've blocked
 * them, or only take invites from friends) is stored as suppressed and never
 * shown, and still counted as sent.
 */
export async function sendInvitations(inviterId: string, groupId: string, input: { userIds: string[]; emails: string[] }) {
  const requested = new Set(input.userIds);
  const emailSet = new Set(input.emails.map(normalizeEmail));
  if (requested.size + emailSet.size === 0) throw new ApiError(400, "Pick someone to invite.");
  if (requested.size + emailSet.size > MAX_INVITES_PER_SUBMIT) throw new ApiError(400, `Invite up to ${MAX_INVITES_PER_SUBMIT} people at a time.`);

  // Durable limits, counted from the database: the in-memory limiter is per
  // server instance and forgets on restart, which is no limit at all for a day.
  const [{ hour }] = await db
    .select({ hour: count() })
    .from(groupInvitations)
    .where(and(eq(groupInvitations.inviterId, inviterId), gt(groupInvitations.createdAt, sql`now() - interval '1 hour'`)));
  const [{ day }] = await db
    .select({ day: count() })
    .from(groupInvitations)
    .where(and(eq(groupInvitations.inviterId, inviterId), gt(groupInvitations.createdAt, sql`now() - interval '1 day'`)));
  if (hour + requested.size + emailSet.size > HOURLY_LIMIT || day + requested.size + emailSet.size > DAILY_LIMIT) {
    throw new ApiError(429, "That's a lot of invites. Try again a little later.");
  }

  const [inviter] = await db.select({ email: users.email }).from(users).where(eq(users.id, inviterId)).limit(1);
  emailSet.delete(inviter.email);
  requested.delete(inviterId);

  // Friends picked by id: only real, accepted friends; resolved to their address.
  const friendRows = requested.size
    ? await db.select({ id: users.id, email: users.email, privacy: users.invitePrivacy }).from(users).where(inArray(users.id, [...requested]))
    : [];
  const targets: { email: string; userId: string | null }[] = [];
  for (const f of friendRows) {
    if (await areFriends(inviterId, f.id)) targets.push({ email: f.email, userId: f.id });
  }
  for (const email of emailSet) {
    if (!targets.some((t) => t.email === email)) targets.push({ email, userId: null });
  }

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${groupId}))`);
    const [group] = await tx.select({ archivedAt: groups.archivedAt }).from(groups).where(and(eq(groups.id, groupId), isNull(groups.deletedAt))).limit(1);
    if (!group) throw new ApiError(404, "Group not found");
    if (group.archivedAt) throw new ApiError(409, "This group is archived, so it's read-only. Its creator can restore it to make changes.");

    const memberEmails = new Set(
      (await tx.select({ email: users.email }).from(groupMembers).innerJoin(users, eq(users.id, groupMembers.userId)).where(eq(groupMembers.groupId, groupId))).map((r) => r.email)
    );
    const pendingEmails = new Set(
      (
        await tx
          .select({ email: groupInvitations.inviteeEmail })
          .from(groupInvitations)
          // Suppressed ones too: answering "sent" again for an address whose
          // first invite was suppressed, where a real one says "already
          // invited", would tell the inviter they'd been blocked.
          .where(and(eq(groupInvitations.groupId, groupId), inArray(groupInvitations.status, ["pending", "suppressed"]), gt(groupInvitations.expiresAt, sql`now()`)))
      ).map((r) => r.email)
    );

    let sent = 0;
    let alreadyInGroup = 0;
    let alreadyInvited = 0;
    const fresh = targets.filter((t) => {
      if (memberEmails.has(t.email)) return alreadyInGroup++, false;
      if (pendingEmails.has(t.email)) return alreadyInvited++, false;
      return true;
    });
    if (memberEmails.size + pendingEmails.size + fresh.length > GROUP_SIZE_LIMIT) {
      throw new ApiError(409, `A group can have up to ${GROUP_SIZE_LIMIT} people, counting invites.`);
    }

    // An expired pending invite is still "pending" in storage; close it so a
    // new one can take its place under the one-pending-per-address rule.
    if (fresh.length) {
      await tx
        .update(groupInvitations)
        .set({ status: "canceled", respondedAt: new Date() })
        .where(
          and(
            eq(groupInvitations.groupId, groupId),
            inArray(groupInvitations.status, ["pending", "suppressed"]),
            inArray(groupInvitations.inviteeEmail, fresh.map((t) => t.email))
          )
        );
    }

    for (const t of fresh) {
      // Who's behind a typed address is looked up only to honour their
      // privacy and blocks; nothing about it reaches the inviter.
      const [account] = t.userId
        ? [{ id: t.userId }]
        : await tx.select({ id: users.id }).from(users).where(eq(users.email, t.email)).limit(1);
      let suppressed = false;
      if (account) {
        const [prefs] = await tx.select({ privacy: users.invitePrivacy }).from(users).where(eq(users.id, account.id)).limit(1);
        suppressed = (await eitherBlocked(inviterId, account.id)) || (prefs?.privacy === "friends_only" && !(await areFriends(inviterId, account.id)));
      }
      await tx.insert(groupInvitations).values({
        groupId,
        inviterId,
        inviteeEmail: t.email,
        // Only an invite to a friend is tied to an account up front; a typed
        // address is matched later, to whoever verifies it.
        inviteeUserId: t.userId,
        status: suppressed ? "suppressed" : "pending",
        expiresAt: new Date(Date.now() + INVITATION_TTL_DAYS * 86_400_000),
      });
      sent++;
    }
    return { sent, alreadyInGroup, alreadyInvited };
  });
}

const inviter = alias(users, "inviter");

/**
 * Invitations waiting on this person: those made to them as a friend, and
 * those typed as their address, once they've verified it. Never suppressed
 * ones, never expired ones, never for deleted or archived groups.
 */
export async function myInvitations(userId: string) {
  const [me] = await db.select({ email: users.email, verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  if (!me) throw new ApiError(401, "Not signed in");
  const rows = await db
    .select({
      id: groupInvitations.id,
      groupId: groups.id,
      groupName: groups.name,
      emoji: groups.emoji,
      manualMode: groups.manualSettlementMode,
      achEnabled: groups.achEnabled,
      inviterName: inviter.name,
      createdAt: groupInvitations.createdAt,
    })
    .from(groupInvitations)
    .innerJoin(groups, eq(groups.id, groupInvitations.groupId))
    .leftJoin(inviter, eq(inviter.id, groupInvitations.inviterId))
    .where(
      and(
        eq(groupInvitations.status, "pending"),
        gt(groupInvitations.expiresAt, sql`now()`),
        isNull(groups.deletedAt),
        isNull(groups.archivedAt),
        me.verifiedAt
          ? or(eq(groupInvitations.inviteeUserId, userId), and(isNull(groupInvitations.inviteeUserId), eq(groupInvitations.inviteeEmail, me.email)))
          : eq(groupInvitations.inviteeUserId, userId)
      )
    )
    .orderBy(desc(groupInvitations.createdAt));

  const out = [];
  for (const r of rows) {
    // Already a member some other way (a link): not something to answer.
    const [already] = await db.select({ u: groupMembers.userId }).from(groupMembers).where(and(eq(groupMembers.groupId, r.groupId), eq(groupMembers.userId, userId))).limit(1);
    if (already) continue;
    const names = (
      await db.select({ name: users.name }).from(groupMembers).innerJoin(users, eq(users.id, groupMembers.userId)).where(eq(groupMembers.groupId, r.groupId)).orderBy(groupMembers.joinedAt)
    ).map((m) => m.name.split(/\s+/)[0]);
    const options: SettlementOption[] = effectiveOptions(
      { manualMode: r.manualMode as "none" | "trust" | "payment_app", achEnabled: r.achEnabled },
      { stripeAvailable: stripePaymentsEnabled() }
    );
    out.push({
      id: r.id,
      groupName: r.groupName,
      emoji: r.emoji,
      inviter: shortName(r.inviterName),
      memberCount: names.length,
      someNames: names.slice(0, 3),
      settlementOptions: options,
      createdAt: r.createdAt.toISOString(),
    });
  }
  return out;
}

/** The invitation, if it's this person's to answer; otherwise the same not-found as any other. */
async function ownInvitation(userId: string, invitationId: string) {
  const [me] = await db.select({ email: users.email, verifiedAt: users.emailVerifiedAt }).from(users).where(eq(users.id, userId)).limit(1);
  const [inv] = await db.select().from(groupInvitations).where(eq(groupInvitations.id, invitationId)).limit(1);
  const mine = inv && me && (inv.inviteeUserId === userId || (inv.inviteeUserId === null && me.verifiedAt !== null && inv.inviteeEmail === me.email));
  if (!mine || inv.status === "suppressed") throw new ApiError(404, NOT_FOUND);
  return inv;
}

/** Accept: become a member. Re-checked at the moment of accepting. Idempotent for two taps. */
export async function acceptInvitation(userId: string, invitationId: string) {
  const inv = await ownInvitation(userId, invitationId);
  return db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(groupInvitations).where(eq(groupInvitations.id, inv.id)).for("update").limit(1);
    if (fresh.status === "accepted") return { groupId: fresh.groupId, alreadyMember: true };
    if (fresh.status !== "pending" || fresh.expiresAt.getTime() <= Date.now()) {
      throw new ApiError(409, fresh.status === "canceled" ? "This invite was canceled. Ask for a new one." : "This invite has expired. Ask for a new one.");
    }
    // Ties a typed-email invite to the account that verified it, so the
    // membership grant below settles it like a friend invite.
    if (!fresh.inviteeUserId) await tx.update(groupInvitations).set({ inviteeUserId: userId }).where(eq(groupInvitations.id, fresh.id));
    const result = await joinGroupInTx(tx, userId, fresh.groupId);
    return { groupId: fresh.groupId, alreadyMember: result.alreadyMember };
  });
}

/** Decline: quietly. The inviter isn't told; they'll see "Didn't join". */
export async function declineInvitation(userId: string, invitationId: string) {
  const inv = await ownInvitation(userId, invitationId);
  const updated = await db
    .update(groupInvitations)
    // A typed-email invite stays unlinked to the account that declined it:
    // linking it would let the inviter's list show a name, and so reveal
    // that the address has an account.
    .set({ status: "declined", respondedAt: new Date() })
    .where(and(eq(groupInvitations.id, inv.id), eq(groupInvitations.status, "pending")))
    .returning({ id: groupInvitations.id });
  if (updated.length === 0) throw new ApiError(409, "This invite has already been answered.");
}

/** Cancel: the group's creator or whoever sent it. Anyone else gets the same not-found. */
export async function cancelInvitation(userId: string, invitationId: string) {
  const [inv] = await db
    .select({ id: groupInvitations.id, inviterId: groupInvitations.inviterId, status: groupInvitations.status, createdBy: groups.createdBy, groupId: groups.id })
    .from(groupInvitations)
    .innerJoin(groups, eq(groups.id, groupInvitations.groupId))
    .where(eq(groupInvitations.id, invitationId))
    .limit(1);
  if (!inv || (inv.inviterId !== userId && inv.createdBy !== userId)) throw new ApiError(404, NOT_FOUND);
  const [member] = await db.select({ u: groupMembers.userId }).from(groupMembers).where(and(eq(groupMembers.groupId, inv.groupId), eq(groupMembers.userId, userId))).limit(1);
  if (!member) throw new ApiError(404, NOT_FOUND);
  const updated = await db
    .update(groupInvitations)
    .set({ status: "canceled", respondedAt: new Date() })
    .where(and(eq(groupInvitations.id, inv.id), inArray(groupInvitations.status, ["pending", "suppressed"])))
    .returning({ id: groupInvitations.id });
  if (updated.length === 0) throw new ApiError(409, "This invite has already been answered.");
  return inv.groupId;
}

/**
 * For the group page: who's been invited and hasn't joined, and who didn't
 * join in the last 30 days. Suppressed invites read as pending, then as
 * "Didn't join" once they lapse, so the inviter can't tell a block from
 * silence.
 */
export async function loadGroupInvitations(groupId: string) {
  const invitee = alias(users, "invitee");
  const rows = await db
    .select({
      id: groupInvitations.id,
      email: groupInvitations.inviteeEmail,
      inviteeUserId: groupInvitations.inviteeUserId,
      inviteeName: invitee.name,
      inviterId: groupInvitations.inviterId,
      status: groupInvitations.status,
      expiresAt: groupInvitations.expiresAt,
      createdAt: groupInvitations.createdAt,
    })
    .from(groupInvitations)
    .leftJoin(invitee, eq(invitee.id, groupInvitations.inviteeUserId))
    .where(
      and(
        eq(groupInvitations.groupId, groupId),
        // Accepted ones are members now; canceled ones were withdrawn on
        // purpose (or replaced by a fresh invite), so there's nothing to show.
        notInArray(groupInvitations.status, ["accepted", "canceled"]),
        // Still waiting, or stopped waiting in the last 30 days.
        or(
          and(inArray(groupInvitations.status, ["pending", "suppressed"]), gt(groupInvitations.expiresAt, sql`now() - interval '30 days'`)),
          gt(groupInvitations.respondedAt, sql`now() - interval '30 days'`)
        )
      )
    )
    .orderBy(desc(groupInvitations.createdAt));
  const now = Date.now();
  return rows
    .map((r) => {
      const live = (r.status === "pending" || r.status === "suppressed") && r.expiresAt.getTime() > now;
      return {
        id: r.id,
        // A friend (linked when invited) is shown by name; a typed address
        // always as typed, since typed invites are never linked to an account
        // until they're accepted, and accepted ones aren't listed here.
        label: r.inviteeUserId && r.inviteeName ? r.inviteeName : r.email,
        // Only invited friends can be put in an expense before they join.
        splittableUserId: live && r.status === "pending" && r.inviteeUserId ? r.inviteeUserId : null,
        // Who to invite again if this one lapsed: the friend's id, or the
        // address as typed. Never an account found from a typed address.
        friendId: r.inviteeUserId,
        email: r.inviteeUserId ? null : r.email,
        inviterId: r.inviterId,
        state: (live ? "invited" : "didnt_join") as "invited" | "didnt_join",
        createdAt: r.createdAt.toISOString(),
      };
    });
}
