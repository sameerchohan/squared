import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { groups, settlements } from "@/db/schema";
import { loadBalances } from "@/server/group-data";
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

const R = { received: await import("./[groupId]/settlements/received/route") };

beforeEach(resetDb);
afterEach(() => vi.unstubAllEnvs());

const record = (as: string, groupId: string, fromUser: string, amountCents: number) =>
  call(R.received.POST, { as, params: { groupId }, body: { fromUser, amountCents } });
const net = async (groupId: string) => new Map((await loadBalances(groupId)).balances.map((b) => [b.userId, b.netCents]));

/** Alex paid $90 for three; Blair and Casey each owe Alex $30. */
async function setup(overrides: Partial<typeof groups.$inferInsert> = {}) {
  const alex = await makeUser({ name: "Alex" });
  const blair = await makeUser({ name: "Blair" });
  const casey = await makeUser({ name: "Casey" });
  const outsider = await makeUser({ name: "Outsider" });
  const group = await makeGroup(alex.id, [blair.id, casey.id], overrides);
  await makeExpense(group.id, alex.id, { [alex.id]: 3000, [blair.id]: 3000, [casey.id]: 3000 });
  return { alex, blair, casey, outsider, group };
}

describe("recording a payment made to you", () => {
  it("counts at once, and moves both balances by exactly the amount", async () => {
    const { alex, blair, casey, group } = await setup();
    const res = await record(alex.id, group.id, blair.id, 2000);
    expect(res.status).toBe(201);
    const [row] = await db.select().from(settlements).where(eq(settlements.id, res.body.settlementId as string));
    expect(row).toMatchObject({ fromUser: blair.id, toUser: alex.id, amountCents: 2000, method: "received", status: "succeeded", paymentApp: null });
    const after = await net(group.id);
    expect(after.get(alex.id)).toBe(4000);
    expect(after.get(blair.id)).toBe(-1000);
    expect(after.get(casey.id)).toBe(-3000);
    // Nothing created or lost.
    expect([...after.values()].reduce((a, b) => a + b, 0)).toBe(0);
  });

  it("can clear a debt in full, and not a cent more", async () => {
    const { alex, blair, group } = await setup();
    const over = await record(alex.id, group.id, blair.id, 3001);
    expect(over.status).toBe(400);
    expect(over.body.error).toBe("That's more than Blair owes you here (up to $30.00).");
    expect((await record(alex.id, group.id, blair.id, 3000)).status).toBe(201);
    expect((await net(group.id)).get(blair.id)).toBe(0);
    const again = await record(alex.id, group.id, blair.id, 1);
    expect(again.status).toBe(400);
    expect(again.body.error).toBe("Blair doesn't owe anything in this group.");
  });

  it("is capped by what the recorder is owed, not just what the payer owes", async () => {
    // Blair owes $60 in all, split between two creditors; Alex is owed $30 of it.
    const alex = await makeUser({ name: "Alex" });
    const blair = await makeUser({ name: "Blair" });
    const casey = await makeUser({ name: "Casey" });
    const group = await makeGroup(alex.id, [blair.id, casey.id]);
    await makeExpense(group.id, alex.id, { [alex.id]: 0, [blair.id]: 3000 });
    await makeExpense(group.id, casey.id, { [casey.id]: 0, [blair.id]: 3000 });
    expect((await record(alex.id, group.id, blair.id, 3500)).status).toBe(400);
    expect((await record(alex.id, group.id, blair.id, 3000)).status).toBe(201);
    expect((await net(group.id)).get(alex.id)).toBe(0);
  });

  it("only the person paid can record it; someone who isn't owed is refused", async () => {
    const { blair, casey, group } = await setup();
    // Casey says Blair paid her, but Casey is owed nothing.
    const res = await record(casey.id, group.id, blair.id, 500);
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("You're not owed anything in this group.");
    expect(await db.select().from(settlements)).toHaveLength(0);
  });

  it("works whatever the group's settle-up method, even bank transfer only, which prod has off", async () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "");
    const { alex, blair, group } = await setup({ manualSettlementMode: "none", achEnabled: true });
    expect((await record(alex.id, group.id, blair.id, 1000)).status).toBe(201);
  });

  it("refuses yourself, outsiders, an archived group, and a bad body", async () => {
    const { alex, blair, outsider, group } = await setup();
    expect((await record(alex.id, group.id, alex.id, 100)).status).toBe(400);
    expect((await record(alex.id, group.id, outsider.id, 100)).status).toBe(404);
    expect((await record(outsider.id, group.id, blair.id, 100)).status).toBe(404);
    expect((await call(R.received.POST, { as: alex.id, params: { groupId: group.id }, body: { fromUser: blair.id, amountCents: 0 } })).status).toBe(400);
    expect((await call(R.received.POST, { as: alex.id, params: { groupId: group.id }, body: { fromUser: blair.id, amountCents: 12.5 } })).status).toBe(400);
    await db.update(groups).set({ archivedAt: new Date() }).where(eq(groups.id, group.id));
    expect((await record(alex.id, group.id, blair.id, 100)).status).toBe(409);
    expect(await db.select().from(settlements)).toHaveLength(0);
  });

  it("two recordings at once can't overpay", async () => {
    const { alex, blair, group } = await setup();
    const results = await Promise.all([record(alex.id, group.id, blair.id, 2000), record(alex.id, group.id, blair.id, 2000)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await net(group.id)).get(blair.id)).toBe(-1000);
  });
});
