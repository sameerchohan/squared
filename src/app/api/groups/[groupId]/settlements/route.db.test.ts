import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { settlements, users } from "@/db/schema";
import { loadBalances } from "@/server/group-data";
import { holdTransaction, someoneIsBlocked, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";
import { call, flushAfterResponse, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));

// Stripe is faked: what matters here is what Squared asks Stripe to do, and
// what it does when Stripe answers or fails. The real Checkout is exercised
// on dev against Stripe's test mode.
const stripe = vi.hoisted(() => ({
  create: vi.fn(),
}));
vi.mock("@/server/stripe", () => ({
  getStripe: () => ({ checkout: { sessions: { create: stripe.create } } }),
}));

const mail = vi.hoisted(() => ({ claims: [] as Record<string, unknown>[], declines: [] as Record<string, unknown>[] }));
vi.mock("@/server/mailer", () => ({
  sendPaymentClaimEmail: async (p: Record<string, unknown>) => void mail.claims.push(p),
  sendPaymentDeclinedEmail: async (p: Record<string, unknown>) => void mail.declines.push(p),
  sendPasswordResetEmail: async () => {},
}));

const { POST } = await import("./route");

beforeEach(async () => {
  await resetDb();
  mail.claims.length = 0;
  mail.declines.length = 0;
  stripe.create.mockReset();
  vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "true");
});
afterEach(() => vi.unstubAllEnvs());

type GroupOpts = Parameters<typeof makeGroup>[2];

/** Alex (owner) paid $40 for dinner; Blair owes $20. */
async function scenario(groupOpts: GroupOpts = { manualSettlementMode: "payment_app" }, alexHandles = {}) {
  const alex = await makeUser({ name: "Alex", ...alexHandles });
  const blair = await makeUser({ name: "Blair" });
  const group = await makeGroup(alex.id, [blair.id], { name: "Austin Trip", ...groupOpts });
  await makeExpense(group.id, alex.id, { [alex.id]: 2000, [blair.id]: 2000 });
  return { alex, blair, group };
}

const settle = (as: string, groupId: string, body: Record<string, unknown>) =>
  call(POST, { as, params: { groupId }, body });

async function rowOf(id: string) {
  const [row] = await db.select().from(settlements).where(eq(settlements.id, id));
  return row;
}

describe("the group's settings decide which methods are allowed", () => {
  it("refuses Trust in a payment-app group, naming who can change it", async () => {
    const { alex, blair, group } = await scenario();
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "cash" });
    expect(res).toMatchObject({
      status: 409,
      body: { error: "This group doesn't use Trust. Ask Alex to change it in group settings." },
    });
  });

  it("tells the owner they can change it themselves", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "trust" });
    await makeExpense(group.id, blair.id, { [alex.id]: 5000, [blair.id]: 0 });
    const res = await settle(alex.id, group.id, { toUser: blair.id, amountCents: 1000, method: "payment_app", paymentApp: "venmo" });
    expect(res.body.error).toBe("This group doesn't use payment apps. You can change that in group settings.");
  });

  it("refuses a payment app in a Trust group", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "trust" }, { venmoUsername: "alex-r" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "venmo" });
    expect(res.status).toBe(409);
  });

  it("refuses a bank transfer in a group without ACH", async () => {
    const { alex, blair, group } = await scenario();
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "stripe" });
    expect(res.body.error).toBe("This group doesn't use bank transfers. Ask Alex to change it in group settings.");
    expect(stripe.create).not.toHaveBeenCalled();
  });

  it("refuses a bank transfer where Stripe is off, even in an ACH group", async () => {
    vi.stubEnv("STRIPE_PAYMENTS_ENABLED", "");
    const { alex, blair, group } = await scenario({ manualSettlementMode: "none", achEnabled: true });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "stripe" });
    expect(res).toMatchObject({ status: 409, body: { error: "Bank transfers aren't available here." } });
  });

  it("records Trust payments as paid, in a Trust group", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "trust" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "cash" });
    expect(res.status).toBe(201);
    expect((await rowOf(res.body.settlementId as string)).status).toBe("succeeded");
  });
});

describe("payment-app payments", () => {
  it("waits for the payee, holds the debt, and hands back the Venmo link", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "venmo" });
    expect(res.status).toBe(201);
    expect(res.body.handoff).toEqual({
      app: "venmo",
      kind: "link",
      url: "https://venmo.com/alex-r?txn=pay&amount=20.00&note=Squared%20%C2%B7%20Austin%20Trip",
      bestEffort: false,
      mobileOnly: false,
    });
    const row = await rowOf(res.body.settlementId as string);
    expect(row).toMatchObject({ status: "awaiting_confirmation", method: "payment_app", paymentApp: "venmo", feeCents: null });
    // The debt is reserved: nothing left to suggest.
    expect((await loadBalances(group.id)).suggestedTransfers).toEqual([]);
  });

  it("hands back Cash App and Zelle details", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, {
      cashappCashtag: "alexr",
      zelleContact: "alex@example.com",
    });
    const cash = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 500, method: "payment_app", paymentApp: "cashapp" });
    expect(cash.body.handoff).toEqual({ app: "cashapp", kind: "link", url: "https://cash.app/$alexr/5.00", noteSupported: false });
  });

  it("hands back Zelle copy details", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { zelleContact: "alex@example.com" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 1234, method: "payment_app", paymentApp: "zelle" });
    expect(res.body.handoff).toEqual({ app: "zelle", kind: "copy", contact: "alex@example.com", amountText: "12.34" });
  });

  it("refuses an app the payee hasn't set up, by name", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "cashapp" });
    expect(res).toMatchObject({ status: 409, body: { error: "Alex hasn't added Cash App yet." } });
    expect(await db.select().from(settlements)).toEqual([]);
  });

  it("allows a partial payment and leaves the rest owed", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    await settle(blair.id, group.id, { toUser: alex.id, amountCents: 750, method: "payment_app", paymentApp: "venmo" });
    const balances = await loadBalances(group.id);
    expect(balances.suggestedTransfers).toEqual([{ fromUser: blair.id, toUser: alex.id, amountCents: 1250 }]);
  });

  it("refuses more than is owed", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2001, method: "payment_app", paymentApp: "venmo" });
    expect(res.status).toBe(400);
  });

  it("refuses a second open claim to the same person, pointing at the first", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const first = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 500, method: "payment_app", paymentApp: "venmo" });
    const second = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 500, method: "payment_app", paymentApp: "venmo" });
    expect(second).toMatchObject({
      status: 409,
      body: {
        error: "You already have a payment to Alex waiting for them to confirm. Finish or cancel that one first.",
        settlementId: first.body.settlementId,
      },
    });
  });

  it("lets exactly one of two simultaneous claims through", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const body = { toUser: alex.id, amountCents: 500, method: "payment_app", paymentApp: "venmo" };
    const results = await Promise.all([settle(blair.id, group.id, body), settle(blair.id, group.id, body)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    const loser = results.find((r) => r.status === 409)!;
    const winner = results.find((r) => r.status === 201)!;
    expect(loser.body.settlementId).toBe(winner.body.settlementId);
    expect(await db.select().from(settlements)).toHaveLength(1);
  });

  it("waits while another request holds the group, then sees its claim and refuses", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const other = await holdTransaction();
    await other.query("SELECT pg_advisory_xact_lock(hashtext($1))", [group.id]);
    const { rows } = await other.query(
      `INSERT INTO settlements (group_id, from_user, to_user, amount_cents, method, payment_app, status)
       VALUES ($1, $2, $3, 500, 'payment_app', 'venmo', 'awaiting_confirmation') RETURNING id`,
      [group.id, blair.id, alex.id]
    );
    const second = settle(blair.id, group.id, { toUser: alex.id, amountCents: 500, method: "payment_app", paymentApp: "venmo" });
    expect(await someoneIsBlocked()).toBe(true);
    await other.release();
    expect(await second).toMatchObject({ status: 409, body: { settlementId: rows[0].id } });
    expect(await db.select().from(settlements)).toHaveLength(1);
  });

  it("waits for a payment in progress before checking the balance, so the debt can't be paid twice", async () => {
    // Only the group lock guards this: the in-flight payment is a bank
    // transfer, which the one-open-claim index doesn't cover.
    const { alex, blair, group } = await scenario(
      { manualSettlementMode: "payment_app", achEnabled: true },
      { venmoUsername: "alex-r" }
    );
    const other = await holdTransaction();
    await other.query("SELECT pg_advisory_xact_lock(hashtext($1))", [group.id]);
    await other.query(
      `INSERT INTO settlements (group_id, from_user, to_user, amount_cents, method, status)
       VALUES ($1, $2, $3, 2000, 'stripe', 'pending')`,
      [group.id, blair.id, alex.id]
    );
    const second = settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "venmo" });
    expect(await someoneIsBlocked()).toBe(true);
    await other.release();
    expect(await second).toMatchObject({ status: 400, body: { error: "You don't owe anything in this group" } });
  });

  it("can't use two simultaneous claims to overpay a debt", async () => {
    // Different apps, so the one-open-claim rule doesn't decide it: only the
    // balance check under the lock can.
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, {
      venmoUsername: "alex-r",
      cashappCashtag: "alexr",
    });
    const results = await Promise.all([
      settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "venmo" }),
      settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "cashapp" }),
    ]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  });

  it("requires the app for a payment-app payment, and only then", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    expect((await settle(blair.id, group.id, { toUser: alex.id, amountCents: 500, method: "payment_app" })).status).toBe(400);
    expect(
      (await settle(blair.id, group.id, { toUser: alex.id, amountCents: 500, method: "cash", paymentApp: "venmo" })).status
    ).toBe(400);
  });

  it("emails the payee after the response", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "venmo" });
    await flushAfterResponse();
    expect(mail.claims).toHaveLength(1);
    expect(mail.claims[0]).toMatchObject({
      to: alex.email,
      payeeName: "Alex",
      payerName: "Blair",
      amount: "$20.00",
      appName: "Venmo",
      groupName: "Austin Trip",
      settlementId: res.body.settlementId,
    });
    expect(String(mail.claims[0].groupUrl)).toMatch(new RegExp(`/groups/${group.id}$`));
  });

  it("doesn't fail the payment when the email can't be sent", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "payment_app" }, { venmoUsername: "alex-r" });
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const original = mail.claims.push;
    mail.claims.push = () => {
      throw new Error("Resend is down");
    };
    try {
      const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "venmo" });
      await flushAfterResponse();
      expect(res.status).toBe(201);
      expect(errors).toHaveBeenCalled();
      // The log names the settlement, not the people.
      const logged = errors.mock.calls.flat().join(" ");
      expect(logged).toContain(String(res.body.settlementId));
      expect(logged).not.toContain(alex.email);
      expect(logged).not.toContain("alex-r");
    } finally {
      mail.claims.push = original;
      errors.mockRestore();
    }
  });
});

describe("bank transfers (ACH, dev only)", () => {
  async function achScenario() {
    const s = await scenario({ manualSettlementMode: "payment_app", achEnabled: true });
    await db
      .update(users)
      .set({ stripeAccountId: "acct_test_alex", stripeOnboardingStatus: "active" })
      .where(eq(users.id, s.alex.id));
    return s;
  }

  it("opens an ACH-only Checkout with the fee on top, paid to the recipient", async () => {
    const { alex, blair, group } = await achScenario();
    stripe.create.mockResolvedValue({ id: "cs_test_1", url: "https://checkout.stripe.test/cs_test_1" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "stripe" });
    expect(res).toMatchObject({ status: 201, body: { checkoutUrl: "https://checkout.stripe.test/cs_test_1", feeCents: 17 } });

    const [params, options] = stripe.create.mock.calls[0];
    expect(params.payment_method_types).toEqual(["us_bank_account"]);
    expect(params.payment_method_options).toEqual({ us_bank_account: { verification_method: "automatic" } });
    expect(params.line_items.map((l: { price_data: { unit_amount: number; product_data: { name: string } } }) => [
      l.price_data.product_data.name,
      l.price_data.unit_amount,
    ])).toEqual([
      ["Settle up with Alex", 2000],
      ["Bank transfer fee", 17],
    ]);
    expect(params.payment_intent_data).toEqual({
      application_fee_amount: 17,
      transfer_data: { destination: "acct_test_alex" },
    });
    expect(params.expires_at - Math.floor(Date.now() / 1000)).toBeGreaterThan(29 * 60);
    expect(options).toEqual({ idempotencyKey: `settlement-${res.body.settlementId}` });

    const row = await rowOf(res.body.settlementId as string);
    expect(row).toMatchObject({ status: "pending", feeCents: 17, amountCents: 2000, stripeCheckoutSessionId: "cs_test_1" });
  });

  it("keeps the fee out of the balance: $20 owed, $20 settles it", async () => {
    const { alex, blair, group } = await achScenario();
    stripe.create.mockResolvedValue({ id: "cs_test_2", url: "https://x" });
    await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "stripe" });
    expect((await loadBalances(group.id)).suggestedTransfers).toEqual([]);
  });

  it("refuses a recipient who hasn't finished Stripe setup", async () => {
    const { alex, blair, group } = await scenario({ manualSettlementMode: "none", achEnabled: true });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "stripe" });
    expect(res).toMatchObject({
      status: 409,
      body: { error: "Alex hasn't finished setting up bank transfers yet, so they can't receive one." },
    });
  });

  it("releases the debt if Stripe fails", async () => {
    const { alex, blair, group } = await achScenario();
    stripe.create.mockRejectedValue(new Error("Stripe is down"));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 2000, method: "stripe" });
    errors.mockRestore();
    expect(res.status).toBe(500);
    const [row] = await db.select().from(settlements);
    expect(row.status).toBe("failed");
    expect((await loadBalances(group.id)).suggestedTransfers).toHaveLength(1);
  });

  it("still means a bank transfer when an old client sends no method", async () => {
    const { alex, blair, group } = await achScenario();
    stripe.create.mockResolvedValue({ id: "cs_test_3", url: "https://x" });
    const res = await settle(blair.id, group.id, { toUser: alex.id, amountCents: 100 });
    expect(res.status).toBe(201);
    expect((await rowOf(res.body.settlementId as string)).method).toBe("stripe");
  });
});

describe("who may settle", () => {
  it("answers an outsider with 404", async () => {
    const { alex, group } = await scenario();
    const outsider = await makeUser();
    const res = await settle(outsider.id, group.id, { toUser: alex.id, amountCents: 100, method: "cash" });
    expect(res.status).toBe(404);
  });

  it("refuses paying someone outside the group", async () => {
    const { blair, group } = await scenario({ manualSettlementMode: "trust" });
    const outsider = await makeUser();
    const res = await settle(blair.id, group.id, { toUser: outsider.id, amountCents: 100, method: "cash" });
    expect(res.status).toBe(404);
  });
});
