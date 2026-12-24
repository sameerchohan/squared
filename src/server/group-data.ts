// The reads behind the dashboard and the group page, in one place.
//
// Each per-resource API route, the combined /overview route, and the
// server-rendered pages all call these, so what a page is first rendered with
// and what it is refreshed with can never disagree.
//
// Everything is returned as plain JSON (dates as ISO strings) — the exact
// shape the browser has always received over the API — so a server-rendered
// first paint hands the client component the same data a refresh would.

import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  expenseGuestShares,
  expenses,
  expenseShares,
  groupGuests,
  groupMembers,
  groups,
  settlements,
  users,
  type ManualSettlementMode,
} from "@/db/schema";
import { computeNetBalances, simplifyDebts } from "@/lib/balances";
import { RELEASED_SETTLEMENT_STATUSES } from "@/lib/settlement-rules";
import { effectiveOptions } from "@/lib/settlement-modes";
import { ApiError } from "./errors";
import { isScanConfigured } from "./receipt-scan";
import { appEnv, stripePaymentsEnabled } from "./features";
import { shareCountsFilter } from "./share-counting";
import { receivedFriendRequests } from "./friend-requests";
import { loadGroupInvitations, myInvitations } from "./invitations";

/** What a value looks like after a trip through JSON: dates become strings. */
export type Jsonified<T> = T extends Date
  ? string
  : T extends (infer U)[]
    ? Jsonified<U>[]
    : T extends object
      ? { [K in keyof T]: Jsonified<T[K]> }
      : T;

/** Dates to ISO strings, exactly as Response.json would send them. */
function asJson<T>(value: T): Jsonified<T> {
  return JSON.parse(JSON.stringify(value));
}

/**
 * The one filter for "this settlement still counts against the debt", used by
 * every query that feeds balances. Spelled out once so a new released status
 * (lib/settlement-rules.ts) takes effect everywhere at the same moment, rather
 * than in whichever queries someone remembered to update.
 */
export function settlementCountsFilter() {
  return notInArray(settlements.status, [...RELEASED_SETTLEMENT_STATUSES]);
}

/**
 * Per-deployment switches the client needs to decide what to render. Fixed
 * for the life of a deployment, so a page reads them once from its first
 * server render and doesn't refetch them.
 */
export function loadFeatures() {
  return { stripePayments: stripePaymentsEnabled(), appEnv: appEnv() };
}

export type Features = ReturnType<typeof loadFeatures>;

export async function loadMe(userId: string) {
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      name: users.name,
      stripeOnboardingStatus: users.stripeOnboardingStatus,
      emailVerified: sql<boolean>`(${users.emailVerifiedAt} IS NOT NULL)`,
    })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) {
    // Valid token for a user that no longer exists.
    throw new ApiError(401, "Not signed in");
  }
  // For the Friends badge: friend requests and group invites waiting on them.
  const waiting = (await receivedFriendRequests(userId)).length + (await myInvitations(userId)).length;
  return { ...user, waiting };
}

export async function loadGroupsForUser(userId: string) {
  const myGroupIds = db
    .select({ groupId: groupMembers.groupId })
    .from(groupMembers)
    .where(eq(groupMembers.userId, userId));

  const rows = await db
    .select({
      id: groups.id,
      name: groups.name,
      createdAt: groups.createdAt,
      memberCount: sql<number>`count(*)::int`,
      archivedAt: groups.archivedAt,
    })
    .from(groups)
    .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
    // A deleted group is gone for every member.
    .where(and(inArray(groups.id, myGroupIds), isNull(groups.deletedAt)))
    .groupBy(groups.id)
    .orderBy(groups.createdAt);

  if (rows.length === 0) return [];

  // The caller's net position in each group. Fetched in two queries for all
  // groups at once rather than per group, then run through the same pure
  // balance function the group page uses, so a total can never disagree with
  // the detail it summarises.
  const groupIds = rows.map((g) => g.id);

  const [shareRows, settlementRows] = await Promise.all([
    db
      .select({
        groupId: expenses.groupId,
        paidBy: expenses.paidBy,
        userId: expenseShares.userId,
        owedCents: expenseShares.owedCents,
      })
      .from(expenseShares)
      .innerJoin(expenses, eq(expenses.id, expenseShares.expenseId))
      .where(and(inArray(expenses.groupId, groupIds), shareCountsFilter())),
    db
      .select({
        groupId: settlements.groupId,
        fromUser: settlements.fromUser,
        toUser: settlements.toUser,
        amountCents: settlements.amountCents,
      })
      .from(settlements)
      .where(
        and(
          inArray(settlements.groupId, groupIds),
          settlementCountsFilter()
        )
      ),
  ]);

  // Payments someone says they've sent the caller, still waiting for the
  // caller to confirm: the badge on each group in the dashboard.
  const awaitingRows = await db
    .select({ groupId: settlements.groupId, count: sql<number>`count(*)::int` })
    .from(settlements)
    .where(
      and(
        inArray(settlements.groupId, groupIds),
        eq(settlements.toUser, userId),
        eq(settlements.status, "awaiting_confirmation")
      )
    )
    .groupBy(settlements.groupId);
  const awaitingByGroup = new Map(awaitingRows.map((r) => [r.groupId, r.count]));

  const netByGroup = new Map<string, number>();
  for (const groupId of groupIds) {
    const net = computeNetBalances(
      shareRows
        .filter((r) => r.groupId === groupId)
        .map((r) => ({
          paidBy: r.paidBy,
          shares: [{ userId: r.userId, owedCents: r.owedCents }],
        })),
      settlementRows.filter((s) => s.groupId === groupId)
    );
    netByGroup.set(groupId, net.get(userId) ?? 0);
  }

  return asJson(
    rows.map((g) => ({
      ...g,
      netCents: netByGroup.get(g.id) ?? 0,
      awaitingMyConfirmation: awaitingByGroup.get(g.id) ?? 0,
    }))
  );
}

export async function loadGroupDetail(groupId: string) {
  const [[group], members] = await Promise.all([
    db.select().from(groups).where(eq(groups.id, groupId)).limit(1),
    db
      .select({
        id: users.id,
        name: users.name,
        email: users.email,
        stripeOnboardingStatus: users.stripeOnboardingStatus,
        joinedAt: groupMembers.joinedAt,
        // Which apps each member can be paid through, as yes/no only. Worked
        // out in SQL so the handles themselves never leave the database
        // here; they are sent only for a specific payment (the hand-off).
        // Must agree with hasHandleFor in lib/payment-handles.ts.
        availableApps: {
          venmo: sql<boolean>`(${users.venmoUsername} IS NOT NULL OR ${users.phoneE164} ~ '^[+]1[0-9]{10}$')`,
          cashapp: sql<boolean>`(${users.cashappCashtag} IS NOT NULL)`,
          zelle: sql<boolean>`(${users.zelleContact} IS NOT NULL OR ${users.phoneE164} IS NOT NULL)`,
          // A Venmo request needs a username; the phone fallback only pays.
          venmoRequests: sql<boolean>`(${users.venmoUsername} IS NOT NULL)`,
          // Which app to show first when paying them. Not a handle.
          preferred: users.preferredPaymentApp,
        },
      })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(eq(groupMembers.groupId, groupId))
      .orderBy(groupMembers.joinedAt),
  ]);
  if (!group) {
    throw new ApiError(404, "Group not found");
  }
  const settlementOptions = effectiveOptions(
    { manualMode: group.manualSettlementMode as ManualSettlementMode, achEnabled: group.achEnabled },
    { stripeAvailable: stripePaymentsEnabled() }
  );
  return asJson({ group: { ...group, settlementOptions }, members });
}

export async function loadGuests(groupId: string) {
  const guests = await db
    .select({
      id: groupGuests.id,
      name: groupGuests.name,
      sponsorUserId: groupGuests.sponsorUserId,
      sponsorName: users.name,
      createdAt: groupGuests.createdAt,
    })
    .from(groupGuests)
    .innerJoin(users, eq(users.id, groupGuests.sponsorUserId))
    .where(
      and(
        eq(groupGuests.groupId, groupId),
        sql`${groupGuests.archivedAt} is null`
      )
    )
    .orderBy(asc(groupGuests.createdAt));
  return asJson(guests);
}

export async function loadExpenses(groupId: string) {
  // Shares and guests are selected by the group they belong to rather than by
  // a list of expense ids, so all three queries can run at once instead of
  // waiting on the first.
  const [expenseRows, shareRows, guestRows] = await Promise.all([
    db
      .select()
      .from(expenses)
      .where(eq(expenses.groupId, groupId))
      .orderBy(desc(expenses.createdAt)),
    db
      .select({
        expenseId: expenseShares.expenseId,
        userId: expenseShares.userId,
        owedCents: expenseShares.owedCents,
        shareCount: expenseShares.shareCount,
        coveredBy: expenseShares.coveredBy,
        // Someone invited but not (or no longer) in the group isn't in the
        // member list, so their name travels with the share.
        name: users.name,
        invited: sql<boolean>`(${expenseShares.invitationId} IS NOT NULL)`,
        counts: sql<boolean>`${shareCountsFilter()}`,
      })
      .from(expenseShares)
      .innerJoin(expenses, eq(expenses.id, expenseShares.expenseId))
      .innerJoin(users, eq(users.id, expenseShares.userId))
      .where(eq(expenses.groupId, groupId))
      // Who owes what is listed in the order the split was written, which is
      // the order the form lists people in. Without this, the order depends
      // on the query plan and can shuffle between page loads.
      .orderBy(sql`${expenseShares}.ctid`),
    // Guest names are joined in rather than stored on the share, so renaming
    // a guest fixes every expense they appear in at once.
    db
      .select({
        expenseId: expenseGuestShares.expenseId,
        guestId: expenseGuestShares.guestId,
        sponsorUserId: expenseGuestShares.sponsorUserId,
        name: groupGuests.name,
      })
      .from(expenseGuestShares)
      .innerJoin(groupGuests, eq(groupGuests.id, expenseGuestShares.guestId))
      .innerJoin(expenses, eq(expenses.id, expenseGuestShares.expenseId))
      .where(eq(expenses.groupId, groupId))
      .orderBy(sql`${expenseGuestShares}.ctid`),
  ]);

  const sharesByExpense = new Map<
    string,
    {
      userId: string;
      owedCents: number;
      shareCount: number;
      coveredBy: string | null;
      name: string;
      invited: boolean;
      counts: boolean;
    }[]
  >();
  for (const share of shareRows) {
    const list = sharesByExpense.get(share.expenseId) ?? [];
    list.push({
      userId: share.userId,
      owedCents: share.owedCents,
      shareCount: share.shareCount,
      coveredBy: share.coveredBy,
      name: share.name,
      invited: share.invited,
      counts: share.counts,
    });
    sharesByExpense.set(share.expenseId, list);
  }

  const guestsByExpense = new Map<
    string,
    { guestId: string; name: string; sponsorUserId: string }[]
  >();
  for (const guest of guestRows) {
    const list = guestsByExpense.get(guest.expenseId) ?? [];
    list.push({
      guestId: guest.guestId,
      name: guest.name,
      sponsorUserId: guest.sponsorUserId,
    });
    guestsByExpense.set(guest.expenseId, list);
  }

  return asJson(
    expenseRows.map((e) => {
      const shares = sharesByExpense.get(e.id) ?? [];
      return {
        ...e,
        shares,
        guests: guestsByExpense.get(e.id) ?? [],
        // People in this expense who were invited and won't be joining: their
        // part is on the payer until someone re-splits it.
        needsResplitFor: shares.filter((x) => !x.counts && x.owedCents > 0).map((x) => x.name),
      };
    })
  );
}

export async function loadBalances(groupId: string) {
  const [shareRows, settlementRows, members] = await Promise.all([
    db
      .select({
        paidBy: expenses.paidBy,
        userId: expenseShares.userId,
        owedCents: expenseShares.owedCents,
      })
      .from(expenseShares)
      .innerJoin(expenses, eq(expenses.id, expenseShares.expenseId))
      .where(and(eq(expenses.groupId, groupId), shareCountsFilter())),
    // Pending and processing settlements count too: money already on its way
    // must not be requested twice. Only failed ones put the debt back.
    db
      .select({
        fromUser: settlements.fromUser,
        toUser: settlements.toUser,
        amountCents: settlements.amountCents,
      })
      .from(settlements)
      .where(
        and(eq(settlements.groupId, groupId), settlementCountsFilter())
      ),
    db
      .select({ id: users.id, name: users.name })
      .from(groupMembers)
      .innerJoin(users, eq(users.id, groupMembers.userId))
      .where(eq(groupMembers.groupId, groupId))
      .orderBy(groupMembers.joinedAt),
  ]);

  // computeNetBalances only needs (payer, sharer, cents) triples, so each
  // share row can stand alone as a one-share expense.
  const net = computeNetBalances(
    shareRows.map((row) => ({
      paidBy: row.paidBy,
      shares: [{ userId: row.userId, owedCents: row.owedCents }],
    })),
    settlementRows
  );

  // Someone invited and included in a split owes their part before they've
  // joined; they're listed too, marked invited, so the totals add up on
  // screen. They can't settle until they join.
  const memberIds = new Set(members.map((m) => m.id));
  const outsiders = [...net.keys()].filter((id) => !memberIds.has(id) && (net.get(id) ?? 0) !== 0);
  const outsiderNames = outsiders.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, outsiders))
    : [];

  return {
    balances: [
      ...members.map((m) => ({ userId: m.id, name: m.name, netCents: net.get(m.id) ?? 0, invited: false })),
      ...outsiderNames.map((o) => ({ userId: o.id, name: o.name, netCents: net.get(o.id) ?? 0, invited: true })),
    ],
    suggestedTransfers: simplifyDebts(net),
  };
}

export async function loadSettlements(groupId: string) {
  const rows = await db
    .select({
      id: settlements.id,
      fromUser: settlements.fromUser,
      toUser: settlements.toUser,
      amountCents: settlements.amountCents,
      method: settlements.method,
      paymentApp: settlements.paymentApp,
      stripePaymentMethodType: settlements.stripePaymentMethodType,
      status: settlements.status,
      resolvedBy: settlements.resolvedBy,
      resolvedAt: settlements.resolvedAt,
      declineReason: settlements.declineReason,
      createdAt: settlements.createdAt,
    })
    .from(settlements)
    .where(eq(settlements.groupId, groupId))
    .orderBy(desc(settlements.createdAt));
  return asJson(rows);
}

/**
 * Everything the group page shows, in one round trip. The caller must already
 * have checked membership. The reads run concurrently, and each sees the
 * database as of its own start, which is the same consistency the page had
 * when it made seven separate requests, just over milliseconds instead of a
 * network's worth of time.
 */
export async function loadGroupOverview(userId: string, groupId: string) {
  const [me, detail, guests, expenseList, balances, settlementList] =
    await Promise.all([
      loadMe(userId),
      loadGroupDetail(groupId),
      loadGuests(groupId),
      loadExpenses(groupId),
      loadBalances(groupId),
      loadSettlements(groupId),
    ]);
  return {
    user: me,
    group: detail.group,
    members: detail.members,
    guests,
    scanEnabled: isScanConfigured(),
    features: loadFeatures(),
    expenses: expenseList,
    balances,
    settlements: settlementList,
    invitations: await loadGroupInvitations(groupId),
  };
}

export type GroupOverview = Awaited<ReturnType<typeof loadGroupOverview>>;

export async function loadDashboard(userId: string) {
  const [user, groupList, invitations] = await Promise.all([
    loadMe(userId),
    loadGroupsForUser(userId),
    myInvitations(userId),
  ]);
  return { user, groups: groupList, invitations, features: loadFeatures() };
}

export type Dashboard = Awaited<ReturnType<typeof loadDashboard>>;
