import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { friendships, groupInvitations, groupMembers, userBlocks, users } from "@/db/schema";
import { orderPair } from "@/lib/social";
import { makeGroup, makeUser, resetDb } from "@/test/db";
import { call, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => {
    if (!session.userId) {
      const { ApiError } = await import("@/server/errors");
      throw new ApiError(401, "Not signed in");
    }
    return session.userId;
  },
  getSessionUserId: async () => session.userId || null,
}));

const R = {
  send: await import("./groups/[groupId]/invitations/route"),
  mine: await import("./invitations/route"),
  accept: await import("./invitations/[invitationId]/accept/route"),
  decline: await import("./invitations/[invitationId]/decline/route"),
  cancel: await import("./invitations/[invitationId]/route"),
  overview: await import("./groups/[groupId]/overview/route"),
  expenses: await import("./groups/[groupId]/expenses/route"),
  expense: await import("./groups/[groupId]/expenses/[expenseId]/route"),
  suggestions: await import("./friends/suggestions/route"),
  link: await import("./groups/[groupId]/invite-link/route"),
  join: await import("./join/[code]/route"),
  archive: await import("./groups/[groupId]/archive/route"),
};

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("JWT_SECRET", "test-secret-0123456789");
});
afterEach(() => vi.unstubAllEnvs());

const send = (as: string, groupId: string, body: { userIds?: string[]; emails?: string[] }) => call(R.send.POST, { as, params: { groupId }, body });
const mine = async (as: string) => (await call(R.mine.GET, { as })).body.invitations as { id: string; groupName: string; inviter: string; memberCount: number; someNames: string[] }[];
const accept = (as: string, invitationId: string) => call(R.accept.POST, { as, params: { invitationId }, body: {} });
const decline = (as: string, invitationId: string) => call(R.decline.POST, { as, params: { invitationId }, body: {} });
const cancel = (as: string, invitationId: string) => call(R.cancel.DELETE, { as, method: "DELETE", params: { invitationId } });
const overview = async (as: string, groupId: string) => (await call(R.overview.GET, { as, params: { groupId } })).body as Record<string, unknown> & {
  invitations: { id: string; label: string; state: string; splittableUserId: string | null; friendId: string | null; email: string | null; inviterId: string }[];
  balances: { balances: { userId: string; netCents: number; invited: boolean }[] };
  expenses: { id: string; needsResplitFor: string[]; shares: { userId: string; counts: boolean; invited: boolean }[] }[];
};
const isMember = async (groupId: string, userId: string) =>
  (await db.select().from(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))).length === 1;
const rows = () => db.select().from(groupInvitations);

async function befriend(a: string, b: string) {
  const [low, high] = orderPair(a, b);
  const now = new Date();
  await db.insert(friendships).values({ userLowId: low, userHighId: high, status: "accepted", source: "shared_group", acceptedAt: now, lastInteractionAt: now });
}

async function setup() {
  const jay = await makeUser({ name: "Jay Patel" });
  const priya = await makeUser({ name: "Priya Shah" });
  const sam = await makeUser({ name: "Sam Lee" });
  const group = await makeGroup(jay.id, [priya.id], { name: "Cabo 2027" });
  await befriend(jay.id, priya.id);
  await befriend(jay.id, sam.id);
  return { jay, priya, sam, group };
}

describe("sending invites", () => {
  it("invites a friend, who sees it in the app, and counts only", async () => {
    const { jay, sam, group } = await setup();
    const res = await send(jay.id, group.id, { userIds: [sam.id] });
    expect(res.status).toBe(201);
    expect(res.body).toEqual({ sent: 1, alreadyInGroup: 0, alreadyInvited: 0 });
    const list = await mine(sam.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ groupName: "Cabo 2027", inviter: "Jay P.", memberCount: 2 });
    expect([...list[0].someNames].sort()).toEqual(["Jay", "Priya"]);
    expect(await isMember(group.id, sam.id)).toBe(false);
  });

  it("ignores ids that aren't the inviter's friends, so nobody can be invited by guessing an id", async () => {
    const { priya, sam, group } = await setup();
    // Priya and Sam aren't friends.
    const res = await send(priya.id, group.id, { userIds: [sam.id] });
    expect(res.body).toEqual({ sent: 0, alreadyInGroup: 0, alreadyInvited: 0 });
    expect(await mine(sam.id)).toHaveLength(0);
  });

  it("answers the same for an address with an account and one without", async () => {
    const { jay, group } = await setup();
    const known = await makeUser({ email: "known@example.com" });
    const a = await send(jay.id, group.id, { emails: [known.email] });
    const b = await send(jay.id, group.id, { emails: ["nobody@example.com"] });
    expect(a.body).toEqual(b.body);
    expect(a.status).toBe(b.status);
  });

  it("normalizes addresses and skips the inviter, members and the already invited", async () => {
    const { jay, priya, group } = await setup();
    await send(jay.id, group.id, { emails: ["new@example.com"] });
    const res = await send(jay.id, group.id, { emails: ["NEW@Example.com", priya.email, jay.email] });
    expect(res.body).toEqual({ sent: 0, alreadyInGroup: 1, alreadyInvited: 1 });
    expect(await rows()).toHaveLength(1);
  });

  it("refuses an empty or oversized submit", async () => {
    const { jay, group } = await setup();
    expect((await send(jay.id, group.id, {})).status).toBe(400);
    const many = Array.from({ length: 26 }, (_, i) => `p${i}@example.com`);
    expect((await send(jay.id, group.id, { emails: many })).status).toBe(400);
  });

  it("limits how many invites one person sends in an hour, counted from the database", async () => {
    const { jay, group } = await setup();
    const other = await makeGroup(jay.id, []);
    await db.insert(groupInvitations).values(
      Array.from({ length: 49 }, (_, i) => ({ groupId: other.id, inviterId: jay.id, inviteeEmail: `old${i}@example.com`, status: "pending", expiresAt: new Date(Date.now() + 86_400_000) }))
    );
    expect((await send(jay.id, group.id, { emails: ["a@example.com"] })).status).toBe(201);
    expect((await send(jay.id, group.id, { emails: ["b@example.com"] })).status).toBe(429);
  });

  it("gives outsiders 404 and refuses an archived group", async () => {
    const { jay, group } = await setup();
    const outsider = await makeUser();
    expect((await send(outsider.id, group.id, { emails: ["x@example.com"] })).status).toBe(404);
    await call(R.archive.POST, { as: jay.id, params: { groupId: group.id }, body: { action: "archive" } });
    expect((await send(jay.id, group.id, { emails: ["x@example.com"] })).status).toBe(409);
  });

  it("re-invites someone whose invite lapsed", async () => {
    const { jay, group } = await setup();
    await send(jay.id, group.id, { emails: ["late@example.com"] });
    await db.update(groupInvitations).set({ expiresAt: new Date(Date.now() - 1000) });
    const res = await send(jay.id, group.id, { emails: ["late@example.com"] });
    expect(res.body).toEqual({ sent: 1, alreadyInGroup: 0, alreadyInvited: 0 });
    expect((await rows()).map((r) => r.status).sort()).toEqual(["canceled", "pending"]);
  });
});

describe("privacy of who's behind an address", () => {
  it("suppresses an invite from someone the invitee blocked, and it looks exactly like a pending one", async () => {
    const { jay, group } = await setup();
    const blocker = await makeUser({ email: "blocker@example.com", emailVerifiedAt: new Date() });
    await db.insert(userBlocks).values({ blockerId: blocker.id, blockedId: jay.id });
    const plain = await send(jay.id, group.id, { emails: ["stranger@example.com"] });
    const blocked = await send(jay.id, group.id, { emails: [blocker.email] });
    expect(blocked.body).toEqual(plain.body);
    expect(await mine(blocker.id)).toHaveLength(0);
    const ov = await overview(jay.id, group.id);
    expect(ov.invitations.map((i) => [i.label, i.state]).sort()).toEqual([
      ["blocker@example.com", "invited"],
      ["stranger@example.com", "invited"],
    ]);
  });

  it("says 'already invited' the second time either way, so a repeat can't reveal a block", async () => {
    const { jay, group } = await setup();
    const blocker = await makeUser({ email: "blocker@example.com" });
    await db.insert(userBlocks).values({ blockerId: blocker.id, blockedId: jay.id });
    await send(jay.id, group.id, { emails: ["stranger@example.com", blocker.email] });
    const again = await send(jay.id, group.id, { emails: ["stranger@example.com", blocker.email] });
    expect(again.body).toEqual({ sent: 0, alreadyInGroup: 0, alreadyInvited: 2 });
  });

  it("honours 'friends only': a stranger's invite is suppressed, a friend's isn't", async () => {
    const { jay, priya, group } = await setup();
    const picky = await makeUser({ email: "picky@example.com", invitePrivacy: "friends_only", emailVerifiedAt: new Date() });
    await befriend(priya.id, picky.id);
    await send(jay.id, group.id, { emails: [picky.email] });
    expect(await mine(picky.id)).toHaveLength(0);
    await db.delete(groupInvitations);
    await send(priya.id, group.id, { userIds: [picky.id] });
    expect(await mine(picky.id)).toHaveLength(1);
  });

  it("shows a typed-address invite only once that address is verified, and only to its owner", async () => {
    const { jay, priya, group } = await setup();
    const kim = await makeUser({ email: "kim@example.com" });
    await send(jay.id, group.id, { emails: ["kim@example.com"] });
    expect(await mine(kim.id)).toHaveLength(0);
    const [inv] = await rows();
    expect((await accept(kim.id, inv.id)).status).toBe(404);
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, kim.id));
    expect(await mine(kim.id)).toHaveLength(1);
    expect(await mine(priya.id)).toHaveLength(0);
    expect((await accept(priya.id, inv.id)).status).toBe(404);
  });

  it("keeps a declined typed invite unlinked, so the inviter still sees only the address", async () => {
    const { jay, group } = await setup();
    const kim = await makeUser({ name: "Kim Secret", email: "kim@example.com", emailVerifiedAt: new Date() });
    await send(jay.id, group.id, { emails: [kim.email] });
    const [inv] = await rows();
    expect((await decline(kim.id, inv.id)).status).toBe(200);
    const [after] = await rows();
    expect(after).toMatchObject({ status: "declined", inviteeUserId: null });
    const ov = await overview(jay.id, group.id);
    expect(ov.invitations).toEqual([expect.objectContaining({ label: "kim@example.com", state: "didnt_join", friendId: null, email: "kim@example.com" })]);
    expect(JSON.stringify(ov)).not.toContain("Kim Secret");
  });
});

describe("answering an invite", () => {
  it("accepting joins the group and befriends everyone in it; a second tap changes nothing", async () => {
    const { jay, priya, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    const [inv] = await rows();
    const first = await accept(sam.id, inv.id);
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ groupId: group.id, alreadyMember: false });
    expect(await isMember(group.id, sam.id)).toBe(true);
    const [low, high] = orderPair(priya.id, sam.id);
    const [f] = await db.select().from(friendships).where(and(eq(friendships.userLowId, low), eq(friendships.userHighId, high)));
    expect(f).toMatchObject({ status: "accepted", source: "shared_group" });
    expect((await accept(sam.id, inv.id)).body).toEqual({ groupId: group.id, alreadyMember: true });
    expect(await mine(sam.id)).toHaveLength(0);
  });

  it("refuses an expired or canceled invite", async () => {
    const { jay, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    const [inv] = await rows();
    await db.update(groupInvitations).set({ expiresAt: new Date(Date.now() - 1000) });
    expect((await accept(sam.id, inv.id)).status).toBe(409);
    await db.update(groupInvitations).set({ expiresAt: new Date(Date.now() + 86_400_000), status: "canceled", respondedAt: new Date() });
    const res = await accept(sam.id, inv.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/canceled/);
    expect(await isMember(group.id, sam.id)).toBe(false);
  });

  it("can't decline twice, or after accepting", async () => {
    const { jay, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    const [inv] = await rows();
    expect((await decline(sam.id, inv.id)).status).toBe(200);
    expect((await decline(sam.id, inv.id)).status).toBe(409);
    expect((await accept(sam.id, inv.id)).status).toBe(409);
  });

  it("drops an invite from the list once its group is archived", async () => {
    const { jay, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    await call(R.archive.POST, { as: jay.id, params: { groupId: group.id }, body: { action: "archive" } });
    expect(await mine(sam.id)).toHaveLength(0);
  });
});

describe("canceling", () => {
  it("lets the inviter or the owner cancel, and nobody else", async () => {
    const { jay, priya, sam, group } = await setup();
    await befriend(priya.id, sam.id);
    await send(priya.id, group.id, { userIds: [sam.id] });
    await send(priya.id, group.id, { emails: ["x@example.com"] });
    const [a, b] = await rows();
    const outsider = await makeUser();
    expect((await cancel(outsider.id, a.id)).status).toBe(404);
    expect((await cancel(sam.id, a.id)).status).toBe(404);
    expect((await cancel(priya.id, a.id)).status).toBe(200);
    expect((await cancel(jay.id, b.id)).status).toBe(200);
    expect((await cancel(jay.id, b.id)).status).toBe(409);
    expect(await mine(sam.id)).toHaveLength(0);
    // Withdrawn on purpose: not listed as "didn't join" with an offer to invite again.
    expect((await overview(jay.id, group.id)).invitations).toEqual([]);
  });

  it("doesn't let an inviter who has left the group cancel", async () => {
    const { jay, priya, group } = await setup();
    await send(priya.id, group.id, { emails: ["x@example.com"] });
    await db.delete(groupMembers).where(and(eq(groupMembers.groupId, group.id), eq(groupMembers.userId, priya.id)));
    const [inv] = await rows();
    expect((await cancel(priya.id, inv.id)).status).toBe(404);
    expect((await cancel(jay.id, inv.id)).status).toBe(200);
  });
});

describe("splitting with someone invited", () => {
  async function dinner(as: string, groupId: string, paidBy: string, ids: string[], cents = 3000) {
    return call(R.expenses.POST, {
      as,
      params: { groupId },
      body: { description: "Dinner", amountCents: cents, paidBy, split: { type: "equal", participants: ids.map((userId) => ({ userId })) } },
    });
  }
  const net = (ov: Awaited<ReturnType<typeof overview>>, id: string) => ov.balances.balances.find((b) => b.userId === id)?.netCents ?? 0;

  it("puts an invited friend in a split, and their part counts while they might join", async () => {
    const { jay, priya, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    const res = await dinner(jay.id, group.id, jay.id, [jay.id, priya.id, sam.id]);
    expect(res.status).toBe(201);
    const ov = await overview(jay.id, group.id);
    expect(ov.invitations[0].splittableUserId).toBe(sam.id);
    expect(net(ov, jay.id)).toBe(2000);
    expect(net(ov, priya.id)).toBe(-1000);
    expect(ov.balances.balances.find((b) => b.userId === sam.id)).toMatchObject({ netCents: -1000, invited: true });
    expect(ov.expenses[0].shares.find((s) => s.userId === sam.id)).toMatchObject({ invited: true, counts: true });
    expect(ov.expenses[0].needsResplitFor).toEqual([]);
  });

  it("when they decline, the payer covers their part and the expense is flagged", async () => {
    const { jay, priya, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    await dinner(jay.id, group.id, jay.id, [jay.id, priya.id, sam.id]);
    const [inv] = await rows();
    await decline(sam.id, inv.id);
    const ov = await overview(jay.id, group.id);
    expect(net(ov, jay.id)).toBe(1000);
    expect(net(ov, priya.id)).toBe(-1000);
    expect(ov.balances.balances.some((b) => b.userId === sam.id)).toBe(false);
    // The group's books still balance.
    expect(ov.balances.balances.reduce((t, b) => t + b.netCents, 0)).toBe(0);
    expect(ov.expenses[0].needsResplitFor).toEqual(["Sam Lee"]);
    expect(ov.expenses[0].shares.find((s) => s.userId === sam.id)).toMatchObject({ counts: false });
  });

  it("the same when the invite is canceled or simply lapses", async () => {
    const { jay, priya, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    await dinner(jay.id, group.id, jay.id, [jay.id, priya.id, sam.id]);
    await db.update(groupInvitations).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(net(await overview(jay.id, group.id), jay.id)).toBe(1000);
  });

  it("re-splitting without them clears the flag", async () => {
    const { jay, priya, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    const { body } = await dinner(jay.id, group.id, jay.id, [jay.id, priya.id, sam.id]);
    const [inv] = await rows();
    await decline(sam.id, inv.id);
    const expenseId = (body.expense as { id: string }).id;
    const res = await call(R.expense.PATCH, {
      as: jay.id,
      method: "PATCH",
      params: { groupId: group.id, expenseId },
      body: { description: "Dinner", amountCents: 3000, paidBy: jay.id, split: { type: "equal", participants: [{ userId: jay.id }, { userId: priya.id }] } },
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const ov = await overview(jay.id, group.id);
    expect(ov.expenses[0].needsResplitFor).toEqual([]);
    expect(net(ov, priya.id)).toBe(-1500);
  });

  it("once they accept, it's an ordinary member's share", async () => {
    const { jay, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    await dinner(jay.id, group.id, jay.id, [jay.id, sam.id], 2000);
    const [inv] = await rows();
    await accept(sam.id, inv.id);
    const ov = await overview(sam.id, group.id);
    expect(ov.balances.balances.find((b) => b.userId === sam.id)).toMatchObject({ netCents: -1000, invited: false });
  });

  it("someone who declined and later joins by link owes their part again", async () => {
    const { jay, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    await dinner(jay.id, group.id, jay.id, [jay.id, sam.id], 2000);
    const [inv] = await rows();
    await decline(sam.id, inv.id);
    expect(net(await overview(jay.id, group.id), jay.id)).toBe(0);
    const { url } = (await call(R.link.POST, { as: jay.id, params: { groupId: group.id }, body: {} })).body as { url: string };
    expect((await call(R.join.POST, { as: sam.id, params: { code: url.split("/join/")[1] }, body: {} })).status).toBe(200);
    const ov = await overview(jay.id, group.id);
    expect(net(ov, sam.id)).toBe(-1000);
    expect(ov.expenses[0].needsResplitFor).toEqual([]);
  });

  it("won't let someone only invited pay, or cover anyone", async () => {
    const { jay, priya, sam, group } = await setup();
    await send(jay.id, group.id, { userIds: [sam.id] });
    expect((await dinner(jay.id, group.id, sam.id, [jay.id, sam.id])).status).toBe(400);
    const covered = await call(R.expenses.POST, {
      as: jay.id,
      params: { groupId: group.id },
      body: { description: "x", amountCents: 1000, split: { type: "equal", participants: [{ userId: jay.id }, { userId: priya.id, coveredBy: sam.id }] } },
    });
    expect(covered.status).toBe(400);
  });

  it("won't put a typed-address invitee in a split, even one with an account", async () => {
    const { jay, group } = await setup();
    const kim = await makeUser({ email: "kim@example.com", emailVerifiedAt: new Date() });
    await send(jay.id, group.id, { emails: [kim.email] });
    expect((await overview(jay.id, group.id)).invitations[0].splittableUserId).toBeNull();
    expect((await dinner(jay.id, group.id, jay.id, [jay.id, kim.id])).status).toBe(400);
  });
});

describe("suggestions", () => {
  it("lists only my own friends, marked if already in or invited to the group", async () => {
    const { jay, priya, sam, group } = await setup();
    const stranger = await makeUser({ name: "Stranger" });
    const other = await makeGroup(jay.id, [sam.id], { name: "Ski week" });
    await send(jay.id, group.id, { userIds: [sam.id] });
    const res = await call(R.suggestions.GET, { as: jay.id, query: { groupId: group.id } });
    expect(res.status).toBe(200);
    const body = res.body as { all: { id: string; status: string | null }[]; pastGroups: { id: string; people: { id: string }[] }[] };
    expect(body.all.map((f) => [f.id, f.status]).sort()).toEqual([[priya.id, "member"], [sam.id, "invited"]].sort());
    expect(JSON.stringify(body)).not.toContain(stranger.id);
    expect(body.pastGroups).toEqual([expect.objectContaining({ id: other.id, people: [expect.objectContaining({ id: sam.id })] })]);
  });

  it("gives 404 for a group I'm not in", async () => {
    const { group } = await setup();
    const outsider = await makeUser();
    expect((await call(R.suggestions.GET, { as: outsider.id, query: { groupId: group.id } })).status).toBe(404);
  });

  it("drops a blocked friend", async () => {
    const { jay, sam } = await setup();
    await db.insert(userBlocks).values({ blockerId: sam.id, blockedId: jay.id });
    const body = (await call(R.suggestions.GET, { as: jay.id })).body as { all: { id: string }[] };
    expect(body.all.some((f) => f.id === sam.id)).toBe(false);
  });
});

it("an invite counts toward the 50-person cap", async () => {
  const { jay, group } = await setup();
  await db.execute(sql`SELECT 1`);
  const many = Array.from({ length: 48 }, (_, i) => `p${i}@example.com`);
  // Two members plus 48 invites is exactly the cap.
  expect((await send(jay.id, group.id, { emails: many.slice(0, 24) })).status).toBe(201);
  expect((await send(jay.id, group.id, { emails: many.slice(24) })).status).toBe(201);
  expect((await send(jay.id, group.id, { emails: ["one-more@example.com"] })).status).toBe(409);
});
