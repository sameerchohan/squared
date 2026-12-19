import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { groups, settlements } from "@/db/schema";
import { holdTransaction, insertSettlement, makeExpense, makeGroup, makeUser, resetDb, someoneIsBlocked } from "@/test/db";
import { call, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));

const R = {
  groups: await import("./route"),
  group: await import("./[groupId]/route"),
  archive: await import("./[groupId]/archive/route"),
  overview: await import("./[groupId]/overview/route"),
  expenses: await import("./[groupId]/expenses/route"),
  expense: await import("./[groupId]/expenses/[expenseId]/route"),
  guests: await import("./[groupId]/guests/route"),
  guest: await import("./[groupId]/guests/[guestId]/route"),
  invitations: await import("./[groupId]/invitations/route"),
  member: await import("./[groupId]/members/[userId]/route"),
  remind: await import("./[groupId]/members/[userId]/remind/route"),
  settlements: await import("./[groupId]/settlements/route"),
  settings: await import("./[groupId]/settings/route"),
  receipt: await import("./[groupId]/receipt-scan/route"),
  resolve: await import("./[groupId]/settlements/[settlementId]/resolve/route"),
};

beforeEach(resetDb);

/** A settled group: Alex paid $20 for both, Blair paid him back. */
async function settled() {
  const alex = await makeUser({ name: "Alex" });
  const blair = await makeUser({ name: "Blair" });
  const group = await makeGroup(alex.id, [blair.id], { name: "Ski trip", manualSettlementMode: "trust" });
  const expense = await makeExpense(group.id, alex.id, { [alex.id]: 1000, [blair.id]: 1000 });
  await insertSettlement({ groupId: group.id, fromUser: blair.id, toUser: alex.id, amountCents: 1000, method: "cash", status: "succeeded" });
  return { alex, blair, group, expense };
}
const archive = (as: string, groupId: string, action = "archive") =>
  call(R.archive.POST, { as, params: { groupId }, body: { action } });
const del = (as: string, groupId: string) => call(R.group.DELETE, { as, method: "DELETE", params: { groupId } });

describe("archiving", () => {
  it("lets the creator archive a settled group; it moves to the archived list for everyone", async () => {
    const { alex, blair, group } = await settled();
    expect(await archive(alex.id, group.id)).toMatchObject({ status: 200, body: { ok: true, archived: true } });
    for (const p of [alex, blair]) {
      const list = (await call(R.groups.GET, { as: p.id })).body.groups as { id: string; archivedAt: string | null }[];
      expect(list.find((g) => g.id === group.id)?.archivedAt).toBeTruthy();
    }
  });

  it("refuses anyone but the creator, and outsiders can't tell it exists", async () => {
    const { blair, group } = await settled();
    expect(await archive(blair.id, group.id)).toMatchObject({
      status: 403,
      body: { error: "Only the group's creator can archive or delete it." },
    });
    const outsider = await makeUser();
    expect((await archive(outsider.id, group.id)).status).toBe(404);
  });

  it("refuses while someone owes money, naming them", async () => {
    const { alex, blair, group } = await settled();
    await makeExpense(group.id, alex.id, { [alex.id]: 300, [blair.id]: 300 });
    expect(await archive(alex.id, group.id)).toMatchObject({
      status: 409,
      body: { error: "Everyone has to be settled up first. Blair still owes $3.00." },
    });
  });

  it("refuses while a payment is still in flight", async () => {
    const { alex, blair, group } = await settled();
    await makeExpense(group.id, alex.id, { [alex.id]: 300, [blair.id]: 300 });
    await db.update(groups).set({ manualSettlementMode: "payment_app" }).where(eq(groups.id, group.id));
    await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 300,
      method: "payment_app",
      paymentApp: "venmo",
      status: "awaiting_confirmation",
    });
    expect((await archive(alex.id, group.id)).body.error).toBe(
      "A payment is still in progress. Once it's confirmed or canceled, try again."
    );
  });

  it("waits for a payment being recorded at the same moment, then sees it", async () => {
    const { alex, blair, group } = await settled();
    const other = await holdTransaction();
    await other.query("SELECT pg_advisory_xact_lock(hashtext($1))", [group.id]);
    await other.query(
      `INSERT INTO settlements (group_id, from_user, to_user, amount_cents, method, status) VALUES ($1, $2, $3, 100, 'stripe', 'pending')`,
      [group.id, blair.id, alex.id]
    );
    const archiving = archive(alex.id, group.id);
    expect(await someoneIsBlocked()).toBe(true);
    await other.release();
    expect((await archiving).status).toBe(409);
  });

  it("refuses archiving twice", async () => {
    const { alex, group } = await settled();
    await archive(alex.id, group.id);
    expect((await archive(alex.id, group.id)).status).toBe(409);
  });
});

describe("an archived group is read-only", () => {
  it("refuses every change, from every route, with the same message", async () => {
    const { alex, blair, group, expense } = await settled();
    const guest = (await call(R.guests.POST, { as: alex.id, params: { groupId: group.id }, body: { name: "Kid", sponsorUserId: alex.id } })).body.guest as { id: string };
    await archive(alex.id, group.id);
    const p = { groupId: group.id };
    const attempts = {
      "add expense": call(R.expenses.POST, { as: alex.id, params: p, body: { description: "x", amountCents: 100, split: { type: "equal", participants: [{ userId: alex.id }] } } }),
      "edit expense": call(R.expense.PATCH, { as: alex.id, method: "PATCH", params: { ...p, expenseId: expense.id }, body: { description: "y" } }),
      "delete expense": call(R.expense.DELETE, { as: alex.id, method: "DELETE", params: { ...p, expenseId: expense.id } }),
      "add guest": call(R.guests.POST, { as: alex.id, params: p, body: { name: "x", sponsorUserId: alex.id } }),
      "edit guest": call(R.guest.PATCH, { as: alex.id, method: "PATCH", params: { ...p, guestId: guest.id }, body: { name: "y" } }),
      "remove guest": call(R.guest.DELETE, { as: alex.id, method: "DELETE", params: { ...p, guestId: guest.id } }),
      "invite": call(R.invitations.POST, { as: alex.id, params: p, body: { emails: ["someone@example.com"] } }),
      "remove member": call(R.member.DELETE, { as: alex.id, method: "DELETE", params: { ...p, userId: blair.id } }),
      "leave": call(R.member.DELETE, { as: blair.id, method: "DELETE", params: { ...p, userId: blair.id } }),
      "remind": call(R.remind.POST, { as: blair.id, params: { ...p, userId: alex.id }, body: {} }),
      "pay": call(R.settlements.POST, { as: blair.id, params: p, body: { toUser: alex.id, amountCents: 100, method: "cash" } }),
      "change options": call(R.settings.PATCH, { as: alex.id, method: "PATCH", params: p, body: { settlementOptions: ["trust"] } }),
      "rename": call(R.group.PATCH, { as: alex.id, method: "PATCH", params: p, body: { name: "New" } }),
      "scan receipt": call(R.receipt.POST, { as: alex.id, params: p, body: {} }),
      "resolve": call(R.resolve.POST, { as: alex.id, params: { ...p, settlementId: expense.id }, body: { action: "confirm" } }),
    };
    for (const [name, attempt] of Object.entries(attempts)) {
      const res = await attempt;
      expect(res.status, name).toBe(409);
      expect(res.body.error, name).toBe("This group is archived, so it's read-only. Its creator can restore it to make changes.");
    }
  });

  it("can still be read by its members", async () => {
    const { alex, blair, group } = await settled();
    await archive(alex.id, group.id);
    const res = await call(R.overview.GET, { as: blair.id, params: { groupId: group.id } });
    expect(res.status).toBe(200);
    expect((res.body.group as { archivedAt: string | null }).archivedAt).toBeTruthy();
  });

  it("is writable again once the creator restores it, and only the creator can", async () => {
    const { alex, blair, group } = await settled();
    await archive(alex.id, group.id);
    expect((await archive(blair.id, group.id, "restore")).status).toBe(403);
    expect((await archive(alex.id, group.id, "restore")).status).toBe(200);
    const res = await call(R.group.PATCH, { as: alex.id, method: "PATCH", params: { groupId: group.id }, body: { name: "Ski trip 2" } });
    expect(res.status).toBe(200);
  });
});

describe("deleting", () => {
  it("removes the group for everyone, but keeps its payment records", async () => {
    const { alex, blair, group } = await settled();
    expect(await del(alex.id, group.id)).toMatchObject({ status: 200, body: { ok: true } });
    for (const p of [alex, blair]) {
      expect((await call(R.overview.GET, { as: p.id, params: { groupId: group.id } })).status).toBe(404);
      expect((await call(R.group.GET, { as: p.id, params: { groupId: group.id } })).status).toBe(404);
      const list = (await call(R.groups.GET, { as: p.id })).body.groups as { id: string }[];
      expect(list.map((g) => g.id)).not.toContain(group.id);
    }
    // The money record survives (settlements never cascade).
    expect(await db.select().from(settlements).where(eq(settlements.groupId, group.id))).toHaveLength(1);
  });

  it("refuses anyone but the creator, and unsettled groups", async () => {
    const { alex, blair, group } = await settled();
    expect((await del(blair.id, group.id)).status).toBe(403);
    await makeExpense(group.id, blair.id, { [alex.id]: 500, [blair.id]: 500 });
    expect(await del(alex.id, group.id)).toMatchObject({
      status: 409,
      body: { error: "Everyone has to be settled up first. You still owe $5.00." },
    });
  });

  it("works from the archive too", async () => {
    const { alex, group } = await settled();
    await archive(alex.id, group.id);
    expect((await del(alex.id, group.id)).status).toBe(200);
  });

  it("answers a second delete, or anything else, with 404", async () => {
    const { alex, group } = await settled();
    await del(alex.id, group.id);
    expect((await del(alex.id, group.id)).status).toBe(404);
    expect((await archive(alex.id, group.id, "restore")).status).toBe(404);
  });
});
