import { and, eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { friendships, groupInvitations, groupInviteLinks, groupMembers, groups, userBlocks, users } from "@/db/schema";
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

const linkRoute = await import("./groups/[groupId]/invite-link/route");
const joinRoute = await import("./join/[code]/route");

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("JWT_SECRET", "test-secret-0123456789");
});
afterEach(() => vi.unstubAllEnvs());

const getLink = (as: string, groupId: string) => call(linkRoute.POST, { as, params: { groupId }, body: {} });
const codeOf = (url: string) => url.split("/join/")[1];
const preview = (code: string) => call(joinRoute.GET, { as: "", params: { code } });
const join = (as: string, code: string) => call(joinRoute.POST, { as, params: { code }, body: {} });
const isMember = async (groupId: string, userId: string) =>
  (await db.select().from(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))).length === 1;

async function setup() {
  const owner = await makeUser({ name: "Jay Patel" });
  const member = await makeUser({ name: "Priya" });
  const group = await makeGroup(owner.id, [member.id], { name: "Cabo 2027", emoji: "🌴" });
  return { owner, member, group };
}

describe("getting the link", () => {
  it("gives any member the group's link, and the same one each time", async () => {
    const { owner, member, group } = await setup();
    const a = await getLink(member.id, group.id);
    const b = await getLink(owner.id, group.id);
    expect(a.status).toBe(200);
    expect(a.body.url).toMatch(/\/join\/[A-Za-z0-9_-]{32}$/);
    expect(b.body.url).toBe(a.body.url);
    expect(a.body).toMatchObject({ maxUses: 25, useCount: 0 });
    // Stored hashed and encrypted, never as the code itself.
    const [row] = await db.select().from(groupInviteLinks);
    expect(JSON.stringify(row)).not.toContain(codeOf(a.body.url as string));
  });

  it("answers an outsider with 404", async () => {
    const { group } = await setup();
    expect((await getLink((await makeUser()).id, group.id)).status).toBe(404);
  });

  it("isn't available in an archived group", async () => {
    const { owner, group } = await setup();
    await db.update(groups).set({ archivedAt: new Date() }).where(eq(groups.id, group.id));
    expect((await getLink(owner.id, group.id)).status).toBe(409);
  });

  it("replaces a link that has expired or run out", async () => {
    const { owner, group } = await setup();
    const first = (await getLink(owner.id, group.id)).body.url;
    await db.update(groupInviteLinks).set({ expiresAt: new Date(Date.now() - 1000) });
    const second = (await getLink(owner.id, group.id)).body.url;
    expect(second).not.toBe(first);
    expect((await preview(codeOf(first as string))).status).toBe(404);
  });
});

describe("the creator's settings", () => {
  it("lets the creator change how long it lasts and how many can use it", async () => {
    const { owner, group } = await setup();
    await getLink(owner.id, group.id);
    const res = await call(linkRoute.PATCH, { as: owner.id, method: "PATCH", params: { groupId: group.id }, body: { duration: "24h", maxUses: 5 } });
    expect(res.status).toBe(200);
    expect(res.body.maxUses).toBe(5);
    const hours = (new Date(res.body.expiresAt as string).getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThan(24.1);
  });

  it("refuses anyone else, and nonsense", async () => {
    const { owner, member, group } = await setup();
    await getLink(owner.id, group.id);
    expect((await call(linkRoute.PATCH, { as: member.id, method: "PATCH", params: { groupId: group.id }, body: { maxUses: 5 } })).status).toBe(403);
    expect((await call(linkRoute.DELETE, { as: member.id, method: "DELETE", params: { groupId: group.id } })).status).toBe(403);
    for (const body of [{}, { maxUses: 0 }, { maxUses: 51 }, { duration: "forever" }, { maxUses: 5, extra: 1 }]) {
      expect((await call(linkRoute.PATCH, { as: owner.id, method: "PATCH", params: { groupId: group.id }, body })).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("resets: the old link stops working at once, and a new one is made next time", async () => {
    const { owner, group } = await setup();
    const old = (await getLink(owner.id, group.id)).body.url as string;
    expect((await call(linkRoute.DELETE, { as: owner.id, method: "DELETE", params: { groupId: group.id } })).status).toBe(200);
    expect((await preview(codeOf(old))).status).toBe(404);
    expect((await join((await makeUser()).id, codeOf(old))).status).toBe(404);
    expect((await getLink(owner.id, group.id)).body.url).not.toBe(old);
  });
});

describe("opening the link", () => {
  it("shows a stranger only the group's name, emoji and who made the link", async () => {
    const { owner, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    const res = await preview(code);
    expect(res).toMatchObject({ status: 200, body: { groupName: "Cabo 2027", emoji: "🌴", inviter: "Jay P." } });
    expect(res.text).not.toContain("Priya");
    expect(res.text).not.toContain("@");
  });

  it("answers every unusable code the same way", async () => {
    const { owner, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    const answers = new Set<string>();
    for (const c of ["x".repeat(32), "short", "../../etc/passwd"]) answers.add((await preview(c)).text);
    await db.update(groupInviteLinks).set({ useCount: 25 });
    answers.add((await preview(code)).text);
    await db.update(groupInviteLinks).set({ useCount: 0 });
    await db.update(groups).set({ deletedAt: new Date() }).where(eq(groups.id, group.id));
    answers.add((await preview(code)).text);
    expect(answers.size).toBe(1);
    expect([...answers][0]).toContain("expired or isn't valid");
  });

  it("joins when signed in, makes friends with everyone, and counts a use", async () => {
    const { owner, member, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    const newbie = await makeUser({ name: "Sam" });
    expect(await join(newbie.id, code)).toMatchObject({ status: 200, body: { groupId: group.id, alreadyMember: false } });
    expect(await isMember(group.id, newbie.id)).toBe(true);
    const pairs = (await db.select().from(friendships)).map((f) => [f.userLowId, f.userHighId].join("+"));
    expect(pairs).toEqual(expect.arrayContaining([orderPair(newbie.id, owner.id).join("+"), orderPair(newbie.id, member.id).join("+")]));
    expect((await db.select().from(groupInviteLinks))[0].useCount).toBe(1);
  });

  it("needs a session to join", async () => {
    const { owner, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    expect((await join("", code)).status).toBe(401);
  });

  it("is a no-op for someone already in the group, and uses nothing", async () => {
    const { owner, member, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    expect((await join(member.id, code)).body.alreadyMember).toBe(true);
    expect((await db.select().from(groupInviteLinks))[0].useCount).toBe(0);
  });

  it("settles the person's pending invite as accepted", async () => {
    const { owner, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    const invited = await makeUser();
    await db.insert(groupInvitations).values({ groupId: group.id, inviterId: owner.id, inviteeEmail: invited.email, inviteeUserId: invited.id, expiresAt: new Date(Date.now() + 86_400_000) });
    await join(invited.id, code);
    expect((await db.select().from(groupInvitations))[0].status).toBe("accepted");
  });

  it("doesn't befriend someone either side has blocked", async () => {
    const { owner, member, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    const newbie = await makeUser();
    await db.insert(userBlocks).values({ blockerId: member.id, blockedId: newbie.id });
    await join(newbie.id, code);
    const pairs = (await db.select().from(friendships)).map((f) => [f.userLowId, f.userHighId].join("+"));
    expect(pairs).toContain(orderPair(newbie.id, owner.id).join("+"));
    expect(pairs).not.toContain(orderPair(newbie.id, member.id).join("+"));
  });

  it("stops at the link's limit, even when several join at once", async () => {
    const { owner, group } = await setup();
    await getLink(owner.id, group.id);
    await call(linkRoute.PATCH, { as: owner.id, method: "PATCH", params: { groupId: group.id }, body: { maxUses: 2 } });
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    const people = await Promise.all(Array.from({ length: 5 }, () => makeUser()));
    const results = await Promise.all(people.map((p) => join(p.id, code)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
    expect(results.filter((r) => r.status === 404)).toHaveLength(3);
    expect((await db.select().from(groupInviteLinks))[0].useCount).toBe(2);
  });

  it("refuses a full group", async () => {
    const { owner, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    const many = await Promise.all(Array.from({ length: 48 }, () => makeUser()));
    await db.insert(groupMembers).values(many.map((u) => ({ groupId: group.id, userId: u.id })));
    expect(await join((await makeUser()).id, code)).toMatchObject({ status: 409, body: { error: "This group is full." } });
  });

  it("refuses an archived group without revealing more than any bad link", async () => {
    const { owner, group } = await setup();
    const code = codeOf((await getLink(owner.id, group.id)).body.url as string);
    await db.update(groups).set({ archivedAt: new Date() }).where(eq(groups.id, group.id));
    expect((await preview(code)).status).toBe(404);
    expect((await join((await makeUser()).id, code)).status).toBe(404);
  });

  it("can't be used to read a group through its code", async () => {
    const { owner, group } = await setup();
    await getLink(owner.id, group.id);
    const res = await preview("A".repeat(32));
    expect(res.status).toBe(404);
    const [u] = await db.select({ n: sql<number>`count(*)::int` }).from(users);
    expect(u.n).toBe(2);
  });
});
