import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { groupMembers, settlements } from "@/db/schema";
import { insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";

// The session is the one thing a route test can't make for real without a
// browser, so it is stubbed: each test says who is asking.
const session = vi.hoisted(() => ({ userId: "" }));
vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));

const { DELETE } = await import("./route");

beforeEach(resetDb);

async function remove(actorId: string, groupId: string, userId: string) {
  session.userId = actorId;
  const res = await DELETE(new Request(`http://test/api/groups/${groupId}/members/${userId}`, { method: "DELETE" }), {
    params: Promise.resolve({ groupId, userId }),
  });
  return { status: res.status, body: await res.json() };
}

async function isMember(groupId: string, userId: string) {
  const rows = await db
    .select()
    .from(groupMembers)
    .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId)));
  return rows.length === 1;
}

/** Alex (owner) paid $40; Blair owes $20 and has said she sent it on Venmo. */
async function pendingScenario() {
  const alex = await makeUser({ name: "Alex" });
  const blair = await makeUser({ name: "Blair" });
  const casey = await makeUser({ name: "Casey" });
  const group = await makeGroup(alex.id, [blair.id, casey.id]);
  await makeExpense(group.id, alex.id, { [alex.id]: 2000, [blair.id]: 2000 });
  const claim = await insertSettlement({
    groupId: group.id,
    fromUser: blair.id,
    toUser: alex.id,
    amountCents: 2000,
    method: "payment_app",
    paymentApp: "venmo",
    status: "awaiting_confirmation",
  });
  return { alex, blair, casey, group, claim };
}

describe("leaving or removing with a payment awaiting confirmation", () => {
  it("stops the payer leaving, naming the payee", async () => {
    const { blair, group } = await pendingScenario();
    const res = await remove(blair.id, group.id, blair.id);
    expect(res).toEqual({ status: 409, body: { error: "Resolve the pending payment with Alex first." } });
    expect(await isMember(group.id, blair.id)).toBe(true);
  });

  it("stops the creator removing the payer, naming both sides", async () => {
    const { alex, blair, group } = await pendingScenario();
    const res = await remove(alex.id, group.id, blair.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toBe("Blair has a payment with you waiting for confirmation. Resolve it first.");
    expect(await isMember(group.id, blair.id)).toBe(true);
  });

  it("stops the payee leaving too", async () => {
    const { alex, group } = await pendingScenario();
    // Alex is also owed nothing net (the pending payment counts), but has
    // paid an expense; the pending payment is reported first regardless.
    const res = await remove(alex.id, group.id, alex.id);
    expect(res).toEqual({ status: 409, body: { error: "Resolve the pending payment with Blair first." } });
  });

  it("still answers a non-creator with 403 before anything else", async () => {
    const { casey, blair, group } = await pendingScenario();
    const res = await remove(casey.id, group.id, blair.id);
    expect(res.status).toBe(403);
    expect(await isMember(group.id, blair.id)).toBe(true);
  });

  it("lets the payer leave once the payment is confirmed and nothing is owed", async () => {
    const { alex, blair, group, claim } = await pendingScenario();
    await db
      .update(settlements)
      .set({ status: "succeeded", resolvedBy: alex.id, resolvedAt: new Date() })
      .where(eq(settlements.id, claim.id));
    const res = await remove(blair.id, group.id, blair.id);
    expect(res).toEqual({ status: 200, body: { ok: true, left: true } });
    expect(await isMember(group.id, blair.id)).toBe(false);
  });

  it("falls back to the balance message once a payment is declined", async () => {
    const { alex, blair, group, claim } = await pendingScenario();
    await db
      .update(settlements)
      .set({ status: "declined", resolvedBy: alex.id, resolvedAt: new Date() })
      .where(eq(settlements.id, claim.id));
    const res = await remove(blair.id, group.id, blair.id);
    expect(res).toEqual({
      status: 409,
      body: { error: "You owe $20.00 in this group. Settle up first." },
    });
  });

  it("doesn't block an unrelated member", async () => {
    const { alex, casey, group } = await pendingScenario();
    const res = await remove(alex.id, group.id, casey.id);
    expect(res.status).toBe(200);
    expect(await isMember(group.id, casey.id)).toBe(false);
  });

  it("ignores a pending payment in a different group", async () => {
    const { blair, alex } = await pendingScenario();
    const other = await makeGroup(alex.id, [blair.id]);
    const res = await remove(blair.id, other.id, blair.id);
    expect(res.status).toBe(200);
  });
});

describe("existing guards still hold", () => {
  it("refuses removing someone who owes money, with the amount", async () => {
    const alex = await makeUser({ name: "Alex" });
    const blair = await makeUser({ name: "Blair" });
    const group = await makeGroup(alex.id, [blair.id]);
    await makeExpense(group.id, alex.id, { [alex.id]: 300, [blair.id]: 300 });
    const res = await remove(alex.id, group.id, blair.id);
    expect(res).toEqual({ status: 409, body: { error: "Blair owes $3.00 in this group. Settle up first." } });
  });

  it("answers 404 to someone outside the group", async () => {
    const alex = await makeUser();
    const blair = await makeUser();
    const outsider = await makeUser();
    const group = await makeGroup(alex.id, [blair.id]);
    const res = await remove(outsider.id, group.id, blair.id);
    expect(res.status).toBe(404);
    expect(await isMember(group.id, blair.id)).toBe(true);
  });

  it("answers 404 for someone not in the group", async () => {
    const alex = await makeUser();
    const blair = await makeUser();
    const group = await makeGroup(alex.id, []);
    const res = await remove(alex.id, group.id, blair.id);
    expect(res).toEqual({ status: 404, body: { error: "That person isn't in this group." } });
  });
});
