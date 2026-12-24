import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { friendPrefs, friendRequests, friendships, groupInvitations, groupMembers, userBlocks, users } from "@/db/schema";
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
  friends: await import("./friends/route"),
  friend: await import("./friends/[friendId]/route"),
  pending: await import("./friends/pending/route"),
  request: await import("./friends/requests/route"),
  cancel: await import("./friends/requests/[requestId]/route"),
  accept: await import("./friends/requests/[requestId]/accept/route"),
  decline: await import("./friends/requests/[requestId]/decline/route"),
  block: await import("./blocks/route"),
  unblock: await import("./blocks/[userId]/route"),
  privacy: await import("./me/privacy/route"),
  suggestions: await import("./friends/suggestions/route"),
  invite: await import("./groups/[groupId]/invitations/route"),
  invitations: await import("./invitations/route"),
};

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("JWT_SECRET", "test-secret-0123456789");
});
afterEach(() => vi.unstubAllEnvs());

type Pending = {
  received: { friendRequests: { id: string; userId: string; name: string; email: string }[]; groupInvites: { id: string; groupName: string }[] };
  sent: { friendRequests: { id: string; email: string }[]; groupInvites: { id: string; groupName: string; label: string }[] };
};
type FriendsList = { friends: { id: string; name: string; hidden: boolean; groupsTogether: number }[]; blocked: { id: string; name: string }[] };

const ask = (as: string, email: string) => call(R.request.POST, { as, body: { email } });
const pending = async (as: string) => (await call(R.pending.GET, { as })).body as Pending;
const friendsOf = async (as: string) => (await call(R.friends.GET, { as })).body as FriendsList;
const accept = (as: string, requestId: string) => call(R.accept.POST, { as, params: { requestId }, body: {} });
const decline = (as: string, requestId: string) => call(R.decline.POST, { as, params: { requestId }, body: {} });
const cancel = (as: string, requestId: string) => call(R.cancel.DELETE, { as, method: "DELETE", params: { requestId } });
const remove = (as: string, friendId: string) => call(R.friend.DELETE, { as, method: "DELETE", params: { friendId } });
const hide = (as: string, friendId: string, hiddenFromSuggestions: boolean) => call(R.friend.PATCH, { as, method: "PATCH", params: { friendId }, body: { hiddenFromSuggestions } });
const block = (as: string, userId: string) => call(R.block.POST, { as, body: { userId } });
const unblock = (as: string, userId: string) => call(R.unblock.DELETE, { as, method: "DELETE", params: { userId } });

const verified = (name: string, email?: string) => makeUser({ name, emailVerifiedAt: new Date(), ...(email ? { email } : {}) });
async function areFriends(a: string, b: string) {
  const [low, high] = orderPair(a, b);
  const [row] = await db.select().from(friendships).where(and(eq(friendships.userLowId, low), eq(friendships.userHighId, high)));
  return row?.status === "accepted";
}
async function befriend(a: string, b: string) {
  const [low, high] = orderPair(a, b);
  const now = new Date();
  await db.insert(friendships).values({ userLowId: low, userHighId: high, status: "accepted", source: "shared_group", acceptedAt: now, lastInteractionAt: now });
}

describe("asking someone to be friends", () => {
  it("answers byte for byte the same for an address with an account and one without", async () => {
    const jay = await verified("Jay Patel");
    await verified("Priya Shah", "priya@example.com");
    const withAccount = await ask(jay.id, "Priya@Example.com ");
    const without = await ask(jay.id, "nobody-here@example.com");
    expect(withAccount.status).toBe(202);
    expect(without.status).toBe(202);
    expect(JSON.stringify(withAccount.body)).toBe(JSON.stringify(without.body));
    // Both read the same in the sender's Sent list: by address, never by name.
    const sent = (await pending(jay.id)).sent.friendRequests.map((r) => r.email).sort();
    expect(sent).toEqual(["nobody-here@example.com", "priya@example.com"]);
    expect(JSON.stringify(await pending(jay.id))).not.toContain("Priya Shah");
  });

  it("shows to the recipient once their address is verified, and accepting makes them friends", async () => {
    const jay = await verified("Jay Patel");
    const priya = await makeUser({ name: "Priya Shah", email: "priya@example.com" });
    await ask(jay.id, "priya@example.com");
    // Unverified: someone else could have signed up with this address.
    expect((await pending(priya.id)).received.friendRequests).toHaveLength(0);
    await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, priya.id));
    const [req] = (await pending(priya.id)).received.friendRequests;
    expect(req).toMatchObject({ name: "Jay Patel", userId: jay.id });
    expect((await accept(priya.id, req.id)).status).toBe(200);
    expect(await areFriends(jay.id, priya.id)).toBe(true);
    expect((await friendsOf(jay.id)).friends.map((f) => f.name)).toEqual(["Priya Shah"]);
    expect((await pending(jay.id)).sent.friendRequests).toHaveLength(0);
    // Twice is not found, not a second friendship.
    expect((await accept(priya.id, req.id)).status).toBe(404);
  });

  it("an unverified account at the address can neither see nor accept the request", async () => {
    const jay = await verified("Jay Patel");
    const impostor = await makeUser({ name: "Not Priya", email: "priya@example.com" });
    await ask(jay.id, "priya@example.com");
    const [row] = await db.select().from(friendRequests);
    expect((await accept(impostor.id, row.id)).status).toBe(404);
    expect(await areFriends(jay.id, impostor.id)).toBe(false);
  });

  it("a decline is silent: the sender still sees Sent, and asking again changes nothing", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah", "priya@example.com");
    await ask(jay.id, "priya@example.com");
    const [req] = (await pending(priya.id)).received.friendRequests;
    expect((await decline(priya.id, req.id)).status).toBe(200);
    expect((await pending(priya.id)).received.friendRequests).toHaveLength(0);
    const before = await pending(jay.id);
    expect(before.sent.friendRequests.map((r) => r.email)).toEqual(["priya@example.com"]);
    const again = await ask(jay.id, "priya@example.com");
    expect(again.status).toBe(202);
    expect(await pending(jay.id)).toEqual(before);
    expect((await pending(priya.id)).received.friendRequests).toHaveLength(0);
    expect(await db.select().from(friendRequests)).toHaveLength(1);
  });

  it("a request to someone who blocked the sender is stored but never shown, and reads as Sent", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah", "priya@example.com");
    await db.insert(userBlocks).values({ blockerId: priya.id, blockedId: jay.id });
    const res = await ask(jay.id, "priya@example.com");
    expect(res.status).toBe(202);
    expect(res.body).toEqual({ ok: true });
    expect((await pending(priya.id)).received.friendRequests).toHaveLength(0);
    expect((await pending(jay.id)).sent.friendRequests.map((r) => r.email)).toEqual(["priya@example.com"]);
    const [row] = await db.select().from(friendRequests);
    expect(row.status).toBe("suppressed");
  });

  it("two people asking for each other become friends at once", async () => {
    const jay = await verified("Jay Patel", "jay@example.com");
    const priya = await verified("Priya Shah", "priya@example.com");
    await ask(jay.id, "priya@example.com");
    await ask(priya.id, "jay@example.com");
    expect(await areFriends(jay.id, priya.id)).toBe(true);
    expect((await pending(jay.id)).sent.friendRequests).toHaveLength(0);
    expect((await pending(priya.id)).received.friendRequests).toHaveLength(0);
  });

  it("doesn't auto-accept for a sender who hasn't verified the address the other person asked for", async () => {
    const realJay = await verified("Jay Patel", "jay@example.com");
    // Someone signed up with Jay's address, unverified, and asks Priya back.
    const priya = await verified("Priya Shah", "priya@example.com");
    await ask(priya.id, "jay@example.com");
    await db.update(users).set({ email: "jay-old@example.com" }).where(eq(users.id, realJay.id));
    const impostor = await makeUser({ name: "Fake Jay", email: "jay@example.com" });
    await ask(impostor.id, "priya@example.com");
    expect(await areFriends(impostor.id, priya.id)).toBe(false);
  });

  it("asking yourself or an existing friend does nothing, with the same answer", async () => {
    const jay = await verified("Jay Patel", "jay@example.com");
    const priya = await verified("Priya Shah", "priya@example.com");
    await befriend(jay.id, priya.id);
    expect((await ask(jay.id, "jay@example.com")).body).toEqual({ ok: true });
    expect((await ask(jay.id, "priya@example.com")).body).toEqual({ ok: true });
    expect(await db.select().from(friendRequests)).toHaveLength(0);
  });

  it("limits requests per sender, counting addresses with and without accounts alike", async () => {
    const jay = await verified("Jay Patel");
    for (let i = 0; i < 20; i++) expect((await ask(jay.id, `person${i}@example.com`)).status).toBe(202);
    const over = await ask(jay.id, "one-more@example.com");
    expect(over.status).toBe(429);
  });

  it("only the sender can take a request back; others get not-found", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah", "priya@example.com");
    const sam = await verified("Sam Lee");
    await ask(jay.id, "priya@example.com");
    const [row] = await db.select().from(friendRequests);
    expect((await cancel(sam.id, row.id)).status).toBe(404);
    expect((await cancel(priya.id, row.id)).status).toBe(404);
    expect((await cancel(jay.id, row.id)).status).toBe(200);
    expect((await pending(priya.id)).received.friendRequests).toHaveLength(0);
    expect((await pending(jay.id)).sent.friendRequests).toHaveLength(0);
  });

  it("rejects ids that aren't ids with not-found, not a server error", async () => {
    const jay = await verified("Jay Patel");
    expect((await accept(jay.id, "not-a-uuid")).status).toBe(404);
    expect((await cancel(jay.id, "1")).status).toBe(404);
    expect((await remove(jay.id, "x")).status).toBe(404);
    expect((await unblock(jay.id, "x")).status).toBe(404);
  });

  it("needs a signed-in person", async () => {
    expect((await call(R.friends.GET, { as: "" })).status).toBe(401);
    expect((await call(R.request.POST, { as: "", body: { email: "a@example.com" } })).status).toBe(401);
  });
});

describe("the friends list", () => {
  it("is only ever the signed-in person's own, with how many groups they share", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah");
    const sam = await verified("Sam Lee");
    await makeGroup(jay.id, [priya.id], { name: "One" });
    await makeGroup(jay.id, [priya.id], { name: "Two" });
    await befriend(jay.id, priya.id);
    await befriend(priya.id, sam.id);
    const jays = await friendsOf(jay.id);
    expect(jays.friends).toEqual([expect.objectContaining({ id: priya.id, groupsTogether: 2, hidden: false })]);
    expect(JSON.stringify(jays)).not.toContain(sam.id);
  });

  it("removing a friend leaves shared groups alone and isn't undone by a second try", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah");
    const group = await makeGroup(jay.id, [priya.id]);
    await befriend(jay.id, priya.id);
    expect((await remove(jay.id, priya.id)).status).toBe(200);
    expect(await areFriends(jay.id, priya.id)).toBe(false);
    expect((await friendsOf(priya.id)).friends).toHaveLength(0);
    const members = await db.select().from(groupMembers).where(eq(groupMembers.groupId, group.id));
    expect(members).toHaveLength(2);
    expect((await remove(jay.id, priya.id)).status).toBe(404);
  });

  it("hiding keeps a friend out of Recent but in the A–Z list, and only for the person who hid them", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah");
    const sam = await verified("Sam Lee");
    await befriend(jay.id, priya.id);
    expect((await hide(jay.id, priya.id, true)).status).toBe(200);
    const s = (await call(R.suggestions.GET, { as: jay.id })).body as { recent: { id: string }[]; all: { id: string; hidden: boolean }[] };
    expect(s.recent.map((p) => p.id)).not.toContain(priya.id);
    expect(s.all).toEqual([expect.objectContaining({ id: priya.id, hidden: true })]);
    expect((await friendsOf(priya.id)).friends[0].hidden).toBe(false);
    // Not a friend: not found.
    expect((await hide(jay.id, sam.id, true)).status).toBe(404);
    await hide(jay.id, priya.id, false);
    const [pref] = await db.select().from(friendPrefs);
    expect(pref.hiddenFromSuggestions).toBe(false);
  });
});

describe("blocking", () => {
  it("can't be aimed at a stranger's id", async () => {
    const jay = await verified("Jay Patel");
    const stranger = await verified("Stranger");
    expect((await block(jay.id, stranger.id)).status).toBe(404);
    expect(await db.select().from(userBlocks)).toHaveLength(0);
  });

  it("ends the friendship, hides their invites and requests, withdraws mine, and is listed only for me", async () => {
    const jay = await verified("Jay Patel", "jay@example.com");
    const priya = await verified("Priya Shah", "priya@example.com");
    const group = await makeGroup(priya.id, [], { name: "Priya's trip" });
    const mine = await makeGroup(jay.id, [], { name: "Jay's trip" });
    await befriend(jay.id, priya.id);
    await call(R.invite.POST, { as: priya.id, params: { groupId: group.id }, body: { userIds: [jay.id] } });
    await call(R.invite.POST, { as: jay.id, params: { groupId: mine.id }, body: { userIds: [priya.id] } });
    expect(((await call(R.invitations.GET, { as: jay.id })).body.invitations as unknown[]).length).toBe(1);

    expect((await block(jay.id, priya.id)).status).toBe(200);
    expect(await areFriends(jay.id, priya.id)).toBe(false);
    // Her invite to me is gone from my list; to her it's still "Invited".
    expect((await call(R.invitations.GET, { as: jay.id })).body.invitations).toEqual([]);
    expect((await pending(priya.id)).sent.groupInvites.map((i) => i.groupName)).toEqual(["Priya's trip"]);
    // My invite to her is withdrawn.
    expect((await call(R.invitations.GET, { as: priya.id })).body.invitations).toEqual([]);
    const statuses = (await db.select({ g: groupInvitations.groupId, s: groupInvitations.status }).from(groupInvitations)).map((r) => [r.g === mine.id ? "mine" : "hers", r.s]).sort();
    expect(statuses).toEqual([["hers", "suppressed"], ["mine", "canceled"]]);

    // Her new request reads as sent to her and never reaches me.
    await ask(priya.id, "jay@example.com");
    expect((await pending(jay.id)).received.friendRequests).toHaveLength(0);
    expect((await pending(priya.id)).sent.friendRequests).toHaveLength(1);

    expect((await friendsOf(jay.id)).blocked.map((b) => b.name)).toEqual(["Priya Shah"]);
    expect((await friendsOf(priya.id)).blocked).toEqual([]);
    // She isn't suggested to me, even through a shared group.
    const s = (await call(R.suggestions.GET, { as: jay.id })).body as { all: unknown[]; pastGroups: unknown[] };
    expect(JSON.stringify(s)).not.toContain(priya.id);

    expect((await unblock(jay.id, priya.id)).status).toBe(200);
    expect((await unblock(jay.id, priya.id)).status).toBe(404);
    // Only the blocker can lift it.
    await block(jay.id, priya.id);
    expect((await unblock(priya.id, jay.id)).status).toBe(404);
  });

  it("works on a groupmate who isn't a friend, and on someone whose request is waiting", async () => {
    const jay = await verified("Jay Patel", "jay@example.com");
    const priya = await verified("Priya Shah");
    const sam = await verified("Sam Lee");
    await makeGroup(jay.id, [priya.id]);
    expect((await block(jay.id, priya.id)).status).toBe(200);
    await ask(sam.id, "jay@example.com");
    expect((await block(jay.id, sam.id)).status).toBe(200);
    // Sam's request is declined, which still reads as Sent to Sam.
    expect((await pending(sam.id)).sent.friendRequests).toHaveLength(1);
    expect((await pending(jay.id)).received.friendRequests).toHaveLength(0);
  });
  it("never shows a request across a block, even one that predates the block's cleanup", async () => {
    // Defence in depth: blocking declines their open requests, but a block
    // that exists without that step (an older row, a direct fix) still hides them.
    const jay = await verified("Jay Patel", "jay@example.com");
    const priya = await verified("Priya Shah");
    await ask(priya.id, "jay@example.com");
    const [row] = await db.select().from(friendRequests);
    await db.insert(userBlocks).values({ blockerId: jay.id, blockedId: priya.id });
    expect((await pending(jay.id)).received.friendRequests).toHaveLength(0);
    expect((await accept(jay.id, row.id)).status).toBe(404);
  });
});

describe("who can invite me", () => {
  it("saves the setting, and a non-friend's invite then never shows", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah", "priya@example.com");
    const res = await call(R.privacy.PATCH, { as: priya.id, method: "PATCH", body: { invitePrivacy: "friends_only" } });
    expect(res.body).toEqual({ invitePrivacy: "friends_only" });
    expect((await call(R.privacy.PATCH, { as: priya.id, method: "PATCH", body: { invitePrivacy: "nobody" } })).status).toBe(400);
    const group = await makeGroup(jay.id, []);
    const sent = await call(R.invite.POST, { as: jay.id, params: { groupId: group.id }, body: { emails: ["priya@example.com"] } });
    expect(sent.body).toEqual({ sent: 1, alreadyInGroup: 0, alreadyInvited: 0 });
    expect((await call(R.invitations.GET, { as: priya.id })).body.invitations).toEqual([]);
  });
});

describe("the pending lists", () => {
  it("show received group invites and friend requests, and what I've sent, to me only", async () => {
    const jay = await verified("Jay Patel");
    const priya = await verified("Priya Shah", "priya@example.com");
    const group = await makeGroup(jay.id, [], { name: "Cabo 2027" });
    await befriend(jay.id, priya.id);
    await call(R.invite.POST, { as: jay.id, params: { groupId: group.id }, body: { userIds: [priya.id], emails: ["new@example.com"] } });
    await ask(jay.id, "someone@example.com");
    const theirs = await pending(priya.id);
    expect(theirs.received.groupInvites.map((i) => i.groupName)).toEqual(["Cabo 2027"]);
    expect(theirs.sent).toEqual({ friendRequests: [], groupInvites: [] });
    const mine = await pending(jay.id);
    expect(mine.sent.groupInvites.map((i) => i.label).sort()).toEqual(["Priya Shah", "new@example.com"]);
    expect(mine.sent.friendRequests.map((r) => r.email)).toEqual(["someone@example.com"]);
    expect(mine.received).toEqual({ friendRequests: [], groupInvites: [] });
  });
});
