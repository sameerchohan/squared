import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { settlements, users } from "@/db/schema";
import { holdTransaction, someoneIsBlocked, insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";
import { call, flushAfterResponse, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));
const mail = vi.hoisted(() => ({ declines: [] as Record<string, unknown>[] }));
vi.mock("@/server/mailer", () => ({
  sendPaymentClaimEmail: async () => {},
  sendPaymentDeclinedEmail: async (p: Record<string, unknown>) => void mail.declines.push(p),
  sendPasswordResetEmail: async () => {},
}));

const resolveRoute = await import("./resolve/route");
const handoffRoute = await import("./handoff/route");
const requestRoute = await import("../../request-link/route");

beforeEach(async () => {
  await resetDb();
  mail.declines.length = 0;
});

/** Blair owes Alex $20 and says she sent $20 on Venmo. Casey is in the group too. */
async function claimed() {
  const alex = await makeUser({ name: "Alex", venmoUsername: "alex-r" });
  const blair = await makeUser({ name: "Blair", venmoUsername: "blair-k" });
  const casey = await makeUser({ name: "Casey" });
  const group = await makeGroup(alex.id, [blair.id, casey.id], { name: "Austin Trip", manualSettlementMode: "payment_app" });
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

const resolve = (as: string, groupId: string, settlementId: string, body: Record<string, unknown>) =>
  call(resolveRoute.POST, { as, params: { groupId, settlementId }, body });
const handoff = (as: string, groupId: string, settlementId: string) =>
  call(handoffRoute.GET, { as, params: { groupId, settlementId } });

async function row(id: string) {
  const [r] = await db.select().from(settlements).where(eq(settlements.id, id));
  return r;
}

describe("resolve: confirm", () => {
  it("lets the payee confirm, records who and when, and returns the fresh group", async () => {
    const { alex, group, claim } = await claimed();
    const res = await resolve(alex.id, group.id, claim.id, { action: "confirm" });
    expect(res.status).toBe(200);
    const r = await row(claim.id);
    expect(r).toMatchObject({ status: "succeeded", resolvedBy: alex.id, declineReason: null });
    expect(r.resolvedAt).toBeInstanceOf(Date);
    // The page gets everything it shows in the same response.
    const overview = res.body as { settlements: { id: string; status: string }[]; balances: { suggestedTransfers: unknown[] } };
    expect(overview.settlements.find((s) => s.id === claim.id)?.status).toBe("succeeded");
    expect(overview.balances.suggestedTransfers).toEqual([]);
  });

  it("refuses the payer confirming their own payment", async () => {
    const { blair, group, claim } = await claimed();
    const res = await resolve(blair.id, group.id, claim.id, { action: "confirm" });
    expect(res.status).toBe(403);
    expect((await row(claim.id)).status).toBe("awaiting_confirmation");
  });

  it("refuses another member", async () => {
    const { casey, group, claim } = await claimed();
    expect((await resolve(casey.id, group.id, claim.id, { action: "confirm" })).status).toBe(403);
  });

  it("answers an outsider with 404", async () => {
    const { group, claim } = await claimed();
    const outsider = await makeUser();
    expect((await resolve(outsider.id, group.id, claim.id, { action: "confirm" })).status).toBe(404);
  });

  it("answers 404 for a payment from another group, even to its payee", async () => {
    const { alex, claim } = await claimed();
    const other = await makeGroup(alex.id, []);
    expect((await resolve(alex.id, other.id, claim.id, { action: "confirm" })).status).toBe(404);
  });

  it("refuses confirming twice", async () => {
    const { alex, group, claim } = await claimed();
    await resolve(alex.id, group.id, claim.id, { action: "confirm" });
    const again = await resolve(alex.id, group.id, claim.id, { action: "confirm" });
    expect(again).toMatchObject({ status: 409, body: { error: "This payment was already confirmed." } });
  });
});

describe("resolve: decline", () => {
  it("reopens the debt, keeps the reason, and emails the payer", async () => {
    const { alex, blair, group, claim } = await claimed();
    const res = await resolve(alex.id, group.id, claim.id, { action: "decline", reason: " Not in my Venmo yet " });
    expect(res.status).toBe(200);
    expect(await row(claim.id)).toMatchObject({ status: "declined", declineReason: "Not in my Venmo yet", resolvedBy: alex.id });
    const overview = res.body as { balances: { suggestedTransfers: unknown[] } };
    expect(overview.balances.suggestedTransfers).toEqual([{ fromUser: blair.id, toUser: alex.id, amountCents: 2000 }]);

    await flushAfterResponse();
    expect(mail.declines).toHaveLength(1);
    expect(mail.declines[0]).toMatchObject({
      to: blair.email,
      payerName: "Blair",
      payeeName: "Alex",
      amount: "$20.00",
      appName: "Venmo",
      reason: "Not in my Venmo yet",
    });
  });

  it("works without a reason", async () => {
    const { alex, group, claim } = await claimed();
    await resolve(alex.id, group.id, claim.id, { action: "decline" });
    expect((await row(claim.id)).declineReason).toBeNull();
  });

  it("refuses a reason over 200 characters and changes nothing", async () => {
    const { alex, group, claim } = await claimed();
    const res = await resolve(alex.id, group.id, claim.id, { action: "decline", reason: "x".repeat(201) });
    expect(res.status).toBe(400);
    expect((await row(claim.id)).status).toBe("awaiting_confirmation");
  });

  it("refuses the payer declining", async () => {
    const { blair, group, claim } = await claimed();
    expect((await resolve(blair.id, group.id, claim.id, { action: "decline" })).status).toBe(403);
    expect(mail.declines).toEqual([]);
  });
});

describe("resolve: cancel", () => {
  it("lets the payer withdraw it, reopening the debt, with no email", async () => {
    const { blair, group, claim } = await claimed();
    const res = await resolve(blair.id, group.id, claim.id, { action: "cancel" });
    expect(res.status).toBe(200);
    expect(await row(claim.id)).toMatchObject({ status: "canceled", resolvedBy: blair.id });
    await flushAfterResponse();
    expect(mail.declines).toEqual([]);
  });

  it("refuses the payee canceling", async () => {
    const { alex, group, claim } = await claimed();
    expect((await resolve(alex.id, group.id, claim.id, { action: "cancel" })).status).toBe(403);
  });

  it("lets the payer start a new payment once it's canceled", async () => {
    const { blair, group, claim, alex } = await claimed();
    await resolve(blair.id, group.id, claim.id, { action: "cancel" });
    await expect(
      insertSettlement({
        groupId: group.id,
        fromUser: blair.id,
        toUser: alex.id,
        amountCents: 2000,
        method: "payment_app",
        paymentApp: "venmo",
        status: "awaiting_confirmation",
      })
    ).resolves.toBeDefined();
  });
});

describe("resolve: races and bad input", () => {
  it("applies only one of a simultaneous confirm and cancel", async () => {
    const { alex, blair, group, claim } = await claimed();
    const results = await Promise.all([
      resolve(alex.id, group.id, claim.id, { action: "confirm" }),
      resolve(blair.id, group.id, claim.id, { action: "cancel" }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const final = await row(claim.id);
    expect(["succeeded", "canceled"]).toContain(final.status);
    // Whoever won is the one recorded.
    const winner = results[0].status === 200 ? alex.id : blair.id;
    expect(final.resolvedBy).toBe(winner);
  });

  it("waits for a concurrent change to the same payment, then sees it and refuses", async () => {
    const { alex, blair, group, claim } = await claimed();
    // Someone else's transaction holds the group's lock and cancels the
    // payment, and hasn't committed yet.
    const other = await holdTransaction();
    await other.query("SELECT pg_advisory_xact_lock(hashtext($1))", [group.id]);
    await other.query(
      "UPDATE settlements SET status = 'canceled', resolved_by = $1, resolved_at = now() WHERE id = $2",
      [blair.id, claim.id]
    );
    const confirming = resolve(alex.id, group.id, claim.id, { action: "confirm" });
    // The confirm can't read the payment until the cancel is decided...
    expect(await someoneIsBlocked()).toBe(true);
    await other.release();
    // ...and then sees it was canceled, rather than overwriting it.
    expect(await confirming).toMatchObject({ status: 409, body: { error: "This payment was already canceled." } });
    expect((await row(claim.id)).status).toBe("canceled");
  });

  it.each([{ action: "approve" }, { action: "confirm", extra: 1 }, {}, { action: "decline", reason: 5 }])(
    "refuses the body %j",
    async (body) => {
      const { alex, group, claim } = await claimed();
      expect((await resolve(alex.id, group.id, claim.id, body)).status).toBe(400);
    }
  );

  it("refuses resolving a Trust payment", async () => {
    const { alex, blair, group } = await claimed();
    const cash = await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 100,
      method: "cash",
      status: "succeeded",
    });
    expect((await resolve(alex.id, group.id, cash.id, { action: "decline" })).status).toBe(409);
  });
});

describe("handoff", () => {
  it("rebuilds the link for the payer", async () => {
    const { blair, group, claim } = await claimed();
    const res = await handoff(blair.id, group.id, claim.id);
    expect(res).toMatchObject({
      status: 200,
      body: { handoff: { app: "venmo", url: "https://venmo.com/alex-r?txn=pay&amount=20.00&note=Squared%20%C2%B7%20Austin%20Trip" } },
    });
  });

  it("uses the payee's current username", async () => {
    const { alex, blair, group, claim } = await claimed();
    await db.update(users).set({ venmoUsername: "alex-new" }).where(eq(users.id, alex.id));
    const res = await handoff(blair.id, group.id, claim.id);
    expect(JSON.stringify(res.body)).toContain("venmo.com/alex-new?");
  });

  it("gives the payee nothing: it carries their own handle, and it isn't theirs to open", async () => {
    const { alex, group, claim } = await claimed();
    const res = await handoff(alex.id, group.id, claim.id);
    expect(res.status).toBe(403);
    expect(res.text).not.toContain("alex-r");
  });

  it("gives another member nothing", async () => {
    const { casey, group, claim } = await claimed();
    const res = await handoff(casey.id, group.id, claim.id);
    expect(res.status).toBe(403);
    expect(res.text).not.toContain("alex-r");
  });

  it("gives an outsider a 404 and nothing else", async () => {
    const { group, claim } = await claimed();
    const outsider = await makeUser();
    const res = await handoff(outsider.id, group.id, claim.id);
    expect(res.status).toBe(404);
    expect(res.text).not.toContain("alex-r");
  });

  it("stops once the payment is resolved", async () => {
    const { alex, blair, group, claim } = await claimed();
    await resolve(alex.id, group.id, claim.id, { action: "confirm" });
    expect((await handoff(blair.id, group.id, claim.id)).status).toBe(409);
  });

  it("says so when the payee has removed the app since", async () => {
    const { alex, blair, group, claim } = await claimed();
    await db.update(users).set({ venmoUsername: null }).where(eq(users.id, alex.id));
    const res = await handoff(blair.id, group.id, claim.id);
    expect(res).toMatchObject({
      status: 409,
      body: { error: "Alex has removed Venmo since you started. Cancel this payment and pay another way." },
    });
  });
});

describe("request link", () => {
  const request = (as: string, groupId: string, query: Record<string, string | number>) =>
    call(requestRoute.GET, { as, params: { groupId }, query });

  async function owed() {
    const alex = await makeUser({ name: "Alex" });
    const blair = await makeUser({ name: "Blair", venmoUsername: "blair-k" });
    const group = await makeGroup(alex.id, [blair.id], { name: "Austin Trip", manualSettlementMode: "payment_app" });
    await makeExpense(group.id, alex.id, { [alex.id]: 4000, [blair.id]: 4000 });
    return { alex, blair, group };
  }

  it("builds a Venmo request to the person who owes you", async () => {
    const { alex, blair, group } = await owed();
    const res = await request(alex.id, group.id, { fromUser: blair.id, amountCents: 4000 });
    expect(res).toEqual({
      status: 200,
      body: { url: "https://venmo.com/blair-k?txn=charge&amount=40.00&note=Squared%20%C2%B7%20Austin%20Trip" },
      text: expect.any(String),
    });
    expect(await db.select().from(settlements)).toEqual([]);
  });

  it("allows asking for part of it", async () => {
    const { alex, blair, group } = await owed();
    expect((await request(alex.id, group.id, { fromUser: blair.id, amountCents: 1000 })).status).toBe(200);
  });

  it("refuses more than they owe, so it can't be used to fish for a username", async () => {
    const { alex, blair, group } = await owed();
    const res = await request(alex.id, group.id, { fromUser: blair.id, amountCents: 4001 });
    expect(res.status).toBe(400);
    expect(res.text).not.toContain("blair-k");
  });

  it("refuses the person who owes asking themselves, or anyone not owed", async () => {
    const { alex, blair, group } = await owed();
    const res = await request(blair.id, group.id, { fromUser: alex.id, amountCents: 100 });
    expect(res.status).toBe(400);
    expect(res.text).not.toContain("blair-k");
  });

  it("says so when they have no Venmo username", async () => {
    const { alex, blair, group } = await owed();
    await db.update(users).set({ venmoUsername: null, phoneE164: "+12815550123" }).where(eq(users.id, blair.id));
    const res = await request(alex.id, group.id, { fromUser: blair.id, amountCents: 4000 });
    expect(res).toMatchObject({
      status: 409,
      body: { error: "Blair hasn't added a Venmo username, so there's no one to send a request to." },
    });
  });

  it("isn't offered in a Trust group", async () => {
    const { alex, blair, group } = await owed();
    const { groups } = await import("@/db/schema");
    await db.update(groups).set({ manualSettlementMode: "trust" }).where(eq(groups.id, group.id));
    expect((await request(alex.id, group.id, { fromUser: blair.id, amountCents: 4000 })).status).toBe(409);
  });

  it("answers outsiders and non-members with 404", async () => {
    const { alex, blair, group } = await owed();
    const outsider = await makeUser({ venmoUsername: "outsider" });
    expect((await request(outsider.id, group.id, { fromUser: blair.id, amountCents: 100 })).status).toBe(404);
    const res = await request(alex.id, group.id, { fromUser: outsider.id, amountCents: 100 });
    expect(res.status).toBe(404);
    expect(res.text).not.toContain("outsider");
  });

  it.each([{}, { fromUser: "nope", amountCents: 100 }, { amountCents: 0 }, { amountCents: "12.5" }] as Record<string, string | number>[])(
    "refuses the query %j",
    async (query) => {
      const { alex, blair, group } = await owed();
      const res = await request(alex.id, group.id, { fromUser: blair.id, ...query });
      expect(res.status).toBe(400);
    }
  );
});
