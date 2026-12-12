import { beforeEach, describe, expect, it } from "vitest";
import { SETTLEMENT_STATUSES, type SettlementStatus } from "@/db/schema";
import { settlementCounts } from "@/lib/settlement-rules";
import { loadBalances, loadGroupsForUser } from "@/server/group-data";
import { groupNetBalances } from "@/server/group-integrity";
import { insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";

// Every query that feeds a balance has to agree on which settlements count.
// This drives each of them (the group page, the dashboard total and the
// integrity check used for leaving) through every status, so a status that
// one query forgets shows up as a disagreement here.

beforeEach(resetDb);

/** The fields a settlement in this status needs to satisfy the schema. */
function settlementFor(status: SettlementStatus, payer: string, payee: string) {
  switch (status) {
    case "awaiting_confirmation":
      return { method: "payment_app", paymentApp: "venmo", status };
    case "declined":
    case "canceled":
      return {
        method: "payment_app",
        paymentApp: "venmo",
        status,
        resolvedBy: status === "declined" ? payee : payer,
        resolvedAt: new Date(),
      };
    default:
      return { method: "stripe", status };
  }
}

describe.each(SETTLEMENT_STATUSES)("a $5 settlement that is %s", (status) => {
  // Alex paid $10 for dinner, Blair owes half.
  async function scenario() {
    const alex = await makeUser({ name: "Alex" });
    const blair = await makeUser({ name: "Blair" });
    const group = await makeGroup(alex.id, [blair.id]);
    await makeExpense(group.id, alex.id, { [alex.id]: 500, [blair.id]: 500 });
    await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 500,
      ...settlementFor(status, blair.id, alex.id),
    });
    return { alex, blair, group };
  }

  const expected = settlementCounts(status) ? 0 : -500;

  it(`leaves Blair at ${expected} on the group page`, async () => {
    const { blair, group } = await scenario();
    const balances = await loadBalances(group.id);
    expect(balances.balances.find((b) => b.userId === blair.id)?.netCents ?? 0).toBe(expected);
    expect(balances.suggestedTransfers.length).toBe(expected === 0 ? 0 : 1);
  });

  it(`leaves Blair at ${expected} in the dashboard total`, async () => {
    const { blair } = await scenario();
    const [summary] = await loadGroupsForUser(blair.id);
    expect(summary.netCents).toBe(expected);
  });

  it(`leaves Blair at ${expected} in the leave/remove check`, async () => {
    const { blair, group } = await scenario();
    const net = await groupNetBalances(group.id);
    expect(net.get(blair.id) ?? 0).toBe(expected);
  });
});

describe("a payment awaiting confirmation", () => {
  it("reserves the debt, so a second payment for the same debt finds nothing owed", async () => {
    const alex = await makeUser();
    const blair = await makeUser();
    const group = await makeGroup(alex.id, [blair.id]);
    await makeExpense(group.id, alex.id, { [alex.id]: 2000, [blair.id]: 2000 });
    await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 2000,
      ...settlementFor("awaiting_confirmation", blair.id, alex.id),
    });
    const net = await groupNetBalances(group.id);
    expect(net.get(blair.id) ?? 0).toBe(0);
    expect(net.get(alex.id) ?? 0).toBe(0);
  });

  it("reserves only the part being paid, leaving the rest owed", async () => {
    const alex = await makeUser();
    const blair = await makeUser();
    const group = await makeGroup(alex.id, [blair.id]);
    await makeExpense(group.id, alex.id, { [alex.id]: 2000, [blair.id]: 2000 });
    await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 750,
      ...settlementFor("awaiting_confirmation", blair.id, alex.id),
    });
    const net = await groupNetBalances(group.id);
    expect(net.get(blair.id)).toBe(-1250);
  });
});
