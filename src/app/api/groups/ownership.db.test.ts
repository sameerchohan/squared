import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { groupMembers, groups } from "@/db/schema";
import { makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";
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
  owner: await import("./[groupId]/owner/route"),
  member: await import("./[groupId]/members/[userId]/route"),
  rename: await import("./[groupId]/route"),
  groupsList: await import("./route"),
};

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("JWT_SECRET", "test-secret-0123456789");
});
afterEach(() => vi.unstubAllEnvs());

const handOver = (as: string, groupId: string, userId: string) => call(R.owner.POST, { as, params: { groupId }, body: { userId } });
const leave = (as: string, groupId: string, newOwnerId?: string) =>
  call(R.member.DELETE, { as, method: "DELETE", params: { groupId, userId: as }, body: newOwnerId ? { newOwnerId } : undefined });
const ownerOf = async (groupId: string) => (await db.select({ o: groups.createdBy }).from(groups).where(eq(groups.id, groupId)))[0].o;
const isMember = async (groupId: string, userId: string) =>
  (await db.select().from(groupMembers).where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)))).length === 1;

async function setup() {
  const alex = await makeUser({ name: "Alex" });
  const blair = await makeUser({ name: "Blair" });
  const casey = await makeUser({ name: "Casey" });
  const outsider = await makeUser({ name: "Outsider" });
  const group = await makeGroup(alex.id, [blair.id, casey.id], { name: "Cabo" });
  return { alex, blair, casey, outsider, group };
}

describe("handing over ownership", () => {
  it("makes another member the owner, who can then do owner things, and the old owner can't", async () => {
    const { alex, blair, group } = await setup();
    const res = await handOver(alex.id, group.id, blair.id);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, owner: { id: blair.id, name: "Blair" } });
    expect(await ownerOf(group.id)).toBe(blair.id);
    expect((await call(R.rename.PATCH, { as: alex.id, method: "PATCH", params: { groupId: group.id }, body: { name: "Mine" } })).status).toBe(403);
    expect((await call(R.rename.PATCH, { as: blair.id, method: "PATCH", params: { groupId: group.id }, body: { name: "Cabo 2027" } })).status).toBe(200);
    expect((await handOver(alex.id, group.id, alex.id)).status).toBe(403);
  });

  it("only the owner can, only to a current member", async () => {
    const { alex, blair, casey, outsider, group } = await setup();
    expect((await handOver(blair.id, group.id, casey.id)).status).toBe(403);
    expect((await handOver(alex.id, group.id, outsider.id)).status).toBe(404);
    expect((await handOver(alex.id, group.id, alex.id)).status).toBe(400);
    // Someone outside the group can't tell it exists.
    expect((await handOver(outsider.id, group.id, outsider.id)).status).toBe(404);
    expect(await ownerOf(group.id)).toBe(alex.id);
  });
});

describe("the owner leaving", () => {
  it("must pick a new owner first, and the handover and leaving happen together", async () => {
    const { alex, blair, group } = await setup();
    const refused = await leave(alex.id, group.id);
    expect(refused.status).toBe(400);
    expect(refused.body.error).toBe("Pick who'll own the group before you leave.");
    expect(await isMember(group.id, alex.id)).toBe(true);

    const ok = await leave(alex.id, group.id, blair.id);
    expect(ok.status).toBe(200);
    expect(await isMember(group.id, alex.id)).toBe(false);
    expect(await ownerOf(group.id)).toBe(blair.id);
  });

  it("can't hand it to someone outside the group, or to themselves", async () => {
    const { alex, outsider, group } = await setup();
    expect((await leave(alex.id, group.id, outsider.id)).status).toBe(400);
    expect((await leave(alex.id, group.id, alex.id)).status).toBe(400);
    expect(await ownerOf(group.id)).toBe(alex.id);
    expect(await isMember(group.id, alex.id)).toBe(true);
  });

  it("is told to settle up first, and nothing changes hands", async () => {
    const { alex, blair, group } = await setup();
    await makeExpense(group.id, blair.id, { [alex.id]: 1000, [blair.id]: 1000 });
    const res = await leave(alex.id, group.id, blair.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/Settle up first/);
    expect(await ownerOf(group.id)).toBe(alex.id);
  });

  it("anyone else leaving needs no new owner, and a stray one is ignored", async () => {
    const { alex, blair, casey, group } = await setup();
    expect((await leave(blair.id, group.id, casey.id)).status).toBe(200);
    expect(await ownerOf(group.id)).toBe(alex.id);
  });

  it("rejects a body that isn't an id", async () => {
    const { alex, group } = await setup();
    expect((await call(R.member.DELETE, { as: alex.id, method: "DELETE", params: { groupId: group.id, userId: alex.id }, body: { newOwnerId: "nope" } })).status).toBe(400);
  });
});

describe("the last member leaving", () => {
  it("archives the group, even after paying for things, and it's gone from their list", async () => {
    const alex = await makeUser({ name: "Alex" });
    const group = await makeGroup(alex.id, [], { name: "Solo trip" });
    await makeExpense(group.id, alex.id, { [alex.id]: 2500 });
    const res = await leave(alex.id, group.id);
    expect(res.status).toBe(200);
    expect(await isMember(group.id, alex.id)).toBe(false);
    const [g] = await db.select().from(groups).where(eq(groups.id, group.id));
    expect(g.archivedAt).not.toBeNull();
    expect(g.deletedAt).toBeNull();
    const list = (await call(R.groupsList.GET, { as: alex.id })).body as { groups: { id: string }[] };
    expect(list.groups.map((x) => x.id)).not.toContain(group.id);
  });

  it("after everyone else has gone, the owner leaving archives it too", async () => {
    const { alex, blair, casey, group } = await setup();
    await leave(blair.id, group.id);
    await leave(casey.id, group.id);
    expect((await leave(alex.id, group.id)).status).toBe(200);
    const [g] = await db.select().from(groups).where(eq(groups.id, group.id));
    expect(g.archivedAt).not.toBeNull();
  });
});
