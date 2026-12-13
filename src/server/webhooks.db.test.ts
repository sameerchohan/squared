import { eq } from "drizzle-orm";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { settlements, stripeEvents } from "@/db/schema";
import { loadBalances } from "@/server/group-data";
import { handleStripeEvent } from "@/server/webhooks";
import { insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";

// The handlers, driven with events shaped like Stripe's. Stripe delivers
// late, out of order and more than once, so most of these check that the
// wrong event at the wrong time changes nothing.

beforeEach(resetDb);

let n = 0;
function event(type: string, object: Record<string, unknown>): Stripe.Event {
  n += 1;
  return { id: `evt_test_${n}_${Date.now()}`, type, data: { object } } as unknown as Stripe.Event;
}
const session = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  object: "checkout.session",
  payment_intent: "pi_test_1",
  payment_status: "unpaid",
  payment_method_types: ["us_bank_account"],
  ...extra,
});

/** Blair owes Alex $20 and has started a bank transfer for it. */
async function achPending(status = "pending") {
  const alex = await makeUser();
  const blair = await makeUser();
  const group = await makeGroup(alex.id, [blair.id], { manualSettlementMode: "none", achEnabled: true });
  await makeExpense(group.id, alex.id, { [alex.id]: 2000, [blair.id]: 2000 });
  const s = await insertSettlement({
    groupId: group.id,
    fromUser: blair.id,
    toUser: alex.id,
    amountCents: 2000,
    method: "stripe",
    feeCents: 17,
    status,
    stripeCheckoutSessionId: "cs_test_1",
  });
  return { alex, blair, group, s };
}

async function row(id: string) {
  const [r] = await db.select().from(settlements).where(eq(settlements.id, id));
  return r;
}

describe("an ACH payment's life", () => {
  it("goes processing on completion, then succeeded when the debit clears", async () => {
    const { s } = await achPending();
    await handleStripeEvent(event("checkout.session.completed", session("cs_test_1")));
    expect(await row(s.id)).toMatchObject({
      status: "processing",
      stripePaymentIntentId: "pi_test_1",
      stripePaymentMethodType: "us_bank_account",
    });
    await handleStripeEvent(event("checkout.session.async_payment_succeeded", session("cs_test_1", { payment_status: "paid" })));
    expect((await row(s.id)).status).toBe("succeeded");
  });

  it("goes failed when the debit fails, and the debt reopens", async () => {
    const { s, group } = await achPending();
    await handleStripeEvent(event("checkout.session.completed", session("cs_test_1")));
    await handleStripeEvent(event("checkout.session.async_payment_failed", session("cs_test_1")));
    expect((await row(s.id)).status).toBe("failed");
    expect((await loadBalances(group.id)).suggestedTransfers).toHaveLength(1);
  });

  it("goes failed when the checkout expires unpaid", async () => {
    const { s } = await achPending();
    await handleStripeEvent(event("checkout.session.expired", session("cs_test_1", { payment_intent: null })));
    expect((await row(s.id)).status).toBe("failed");
  });

  it("still handles an old card payment arriving already paid", async () => {
    const { s } = await achPending();
    await handleStripeEvent(
      event("checkout.session.completed", session("cs_test_1", { payment_status: "paid", payment_method_types: ["card"] }))
    );
    expect(await row(s.id)).toMatchObject({ status: "succeeded", stripePaymentMethodType: "card" });
  });
});

describe("late and out-of-order events", () => {
  it("never moves a cleared payment back to processing", async () => {
    const { s } = await achPending();
    // The success arrived first; the completion, which says unpaid, is late.
    await handleStripeEvent(event("checkout.session.async_payment_succeeded", session("cs_test_1", { payment_status: "paid" })));
    await handleStripeEvent(event("checkout.session.completed", session("cs_test_1", { payment_intent: "pi_late" })));
    const r = await row(s.id);
    expect(r.status).toBe("succeeded");
    // What the late event said about the payment is still kept.
    expect(r.stripePaymentIntentId).toBe("pi_late");
  });

  it("never revives a failed payment", async () => {
    const { s } = await achPending("failed");
    await handleStripeEvent(event("checkout.session.async_payment_succeeded", session("cs_test_1", { payment_status: "paid" })));
    expect((await row(s.id)).status).toBe("failed");
  });

  it("never fails a payment that already cleared", async () => {
    const { s } = await achPending("succeeded");
    await handleStripeEvent(event("checkout.session.expired", session("cs_test_1")));
    expect((await row(s.id)).status).toBe("succeeded");
  });

  it("never overwrites a known payment intent with nothing", async () => {
    const { s } = await achPending();
    await handleStripeEvent(event("checkout.session.completed", session("cs_test_1")));
    await handleStripeEvent(
      event("checkout.session.async_payment_succeeded", session("cs_test_1", { payment_status: "paid", payment_intent: null }))
    );
    expect((await row(s.id)).stripePaymentIntentId).toBe("pi_test_1");
  });
});

describe("disputes and returns", () => {
  it("reverses a cleared payment and reopens the debt, logging only the id", async () => {
    const { s, group } = await achPending();
    await handleStripeEvent(event("checkout.session.completed", session("cs_test_1")));
    await handleStripeEvent(event("checkout.session.async_payment_succeeded", session("cs_test_1", { payment_status: "paid" })));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await handleStripeEvent(event("charge.dispute.created", { id: "dp_1", object: "dispute", payment_intent: "pi_test_1", amount: 2017 }));
    expect((await row(s.id)).status).toBe("reversed");
    expect((await loadBalances(group.id)).suggestedTransfers).toHaveLength(1);
    expect(warn.mock.calls.flat().join(" ")).toBe(`[webhook] settlement ${s.id} reversed by a dispute; its debt is open again.`);
    warn.mockRestore();
  });

  it("doesn't reverse a payment that never cleared", async () => {
    const { s } = await achPending();
    await handleStripeEvent(event("checkout.session.completed", session("cs_test_1")));
    await handleStripeEvent(event("charge.dispute.created", { id: "dp_2", object: "dispute", payment_intent: "pi_test_1" }));
    expect((await row(s.id)).status).toBe("processing");
  });

  it("ignores a dispute for a payment it doesn't know", async () => {
    await achPending();
    await expect(
      handleStripeEvent(event("charge.dispute.created", { id: "dp_3", object: "dispute", payment_intent: "pi_other" }))
    ).resolves.toBe("processed");
  });
});

describe("delivery", () => {
  it("processes an event once; a replay is a duplicate and changes nothing", async () => {
    const { s } = await achPending();
    const completed = event("checkout.session.completed", session("cs_test_1"));
    expect(await handleStripeEvent(completed)).toBe("processed");
    await db.update(settlements).set({ status: "pending" }).where(eq(settlements.id, s.id));
    expect(await handleStripeEvent(completed)).toBe("duplicate");
    expect((await row(s.id)).status).toBe("pending");
  });

  it("records events for sessions it never created (another environment on the same account)", async () => {
    const { s } = await achPending();
    const ev = event("checkout.session.completed", session("cs_someone_else", { payment_status: "paid" }));
    expect(await handleStripeEvent(ev)).toBe("processed");
    expect((await row(s.id)).status).toBe("pending");
    expect(await db.select().from(stripeEvents).where(eq(stripeEvents.id, ev.id))).toHaveLength(1);
  });

  it("never touches a payment-app or Trust settlement", async () => {
    const { alex, blair, group } = await achPending();
    const cash = await insertSettlement({
      groupId: group.id,
      fromUser: blair.id,
      toUser: alex.id,
      amountCents: 1,
      method: "cash",
      status: "succeeded",
    });
    await handleStripeEvent(event("charge.dispute.created", { id: "dp_4", object: "dispute", payment_intent: "pi_test_1" }));
    expect((await row(cash.id)).status).toBe("succeeded");
  });
});
