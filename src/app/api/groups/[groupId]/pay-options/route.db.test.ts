import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";
import { call, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));

const { GET } = await import("./route");

beforeEach(resetDb);

/** Blair and Casey each owe Alex $20; Alex has handles. */
async function scenario() {
  const alex = await makeUser({
    name: "Alex",
    venmoUsername: "alex-secret",
    cashappCashtag: "alexsecret",
    zelleContact: "alex-secret@example.com",
    preferredPaymentApp: "cashapp",
  });
  const blair = await makeUser({ name: "Blair", venmoUsername: "blair-secret" });
  const casey = await makeUser({ name: "Casey" });
  const group = await makeGroup(alex.id, [blair.id, casey.id], { name: "Trip", manualSettlementMode: "payment_app" });
  await makeExpense(group.id, alex.id, { [alex.id]: 2000, [blair.id]: 2000, [casey.id]: 2000 });
  return { alex, blair, casey, group };
}

const options = (as: string, groupId: string, toUser: string, amountCents: number | string) =>
  call(GET, { as, params: { groupId }, query: { toUser, amountCents } });

describe("pay options", () => {
  it("gives the person who owes the recipient every way to pay them, preferred first", async () => {
    const { alex, blair, group } = await scenario();
    const res = await options(blair.id, group.id, alex.id, 2000);
    expect(res.status).toBe(200);
    expect((res.body.options as { app: string }[]).map((o) => o.app)).toEqual(["cashapp", "venmo", "zelle"]);
    expect(res.body.options).toContainEqual({ app: "zelle", kind: "copy", contact: "alex-secret@example.com", amountText: "20.00" });
  });

  it("allows asking for part of the debt", async () => {
    const { alex, blair, group } = await scenario();
    expect((await options(blair.id, group.id, alex.id, 500)).status).toBe(200);
  });

  it("refuses more than is owed, so handles can't be fished for", async () => {
    const { alex, blair, group } = await scenario();
    const res = await options(blair.id, group.id, alex.id, 2001);
    expect(res.status).toBe(400);
    expect(res.text).not.toContain("secret");
  });

  it("refuses someone the recipient doesn't owe to: the recipient paying themselves, or a payee asking about a payer", async () => {
    const { alex, blair, group } = await scenario();
    for (const [asker, target] of [
      [alex.id, alex.id],
      [alex.id, blair.id],
    ]) {
      const res = await options(asker, group.id, target, 100);
      expect(res.status).toBe(400);
      expect(res.text).not.toContain("secret");
    }
  });

  it("refuses once the debt is already being paid", async () => {
    const { alex, blair, group } = await scenario();
    await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 2000,
      method: "payment_app",
      paymentApp: "venmo",
      status: "awaiting_confirmation",
    });
    expect((await options(blair.id, group.id, alex.id, 100)).status).toBe(400);
  });

  it("answers an outsider with 404, and a non-member target with 404", async () => {
    const { alex, group } = await scenario();
    const outsider = await makeUser({ venmoUsername: "outsider-secret" });
    const asOutsider = await options(outsider.id, group.id, alex.id, 100);
    expect(asOutsider.status).toBe(404);
    expect(asOutsider.text).not.toContain("secret");
    const aboutOutsider = await options(alex.id, group.id, outsider.id, 100);
    expect(aboutOutsider.status).toBe(404);
    expect(aboutOutsider.text).not.toContain("secret");
  });

  it("isn't offered in a group that doesn't use payment apps", async () => {
    const { alex, blair, group } = await scenario();
    await db.update(groups).set({ manualSettlementMode: "trust" }).where(eq(groups.id, group.id));
    const res = await options(blair.id, group.id, alex.id, 100);
    expect(res.status).toBe(409);
    expect(res.text).not.toContain("secret");
  });

  it.each([{ amountCents: 0 }, { amountCents: "12.5" }, { toUser: "nope" }])("refuses the query %j", async (q) => {
    const { alex, blair, group } = await scenario();
    const res = await call(GET, { as: blair.id, params: { groupId: group.id }, query: { toUser: alex.id, amountCents: 100, ...q } });
    expect(res.status).toBe(400);
  });
});
