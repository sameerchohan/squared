import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import { groups, settlements, users } from "@/db/schema";
import { insertSettlement, makeExpense, makeGroup, makeUser, resetDb } from "@/test/db";
import { call, flushAfterResponse, session } from "@/test/routes";

vi.mock("@/server/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/auth")>()),
  requireUserId: async () => session.userId,
  getSessionUserId: async () => session.userId,
}));
const mail = vi.hoisted(() => ({ handle: [] as Record<string, unknown>[], confirm: [] as Record<string, unknown>[], failNext: false }));
vi.mock("@/server/mailer", () => ({
  sendPaymentClaimEmail: async () => {},
  sendPaymentDeclinedEmail: async () => {},
  sendPasswordResetEmail: async () => {},
  sendHandleReminderEmail: async (p: Record<string, unknown>) => void mail.handle.push(p),
  sendConfirmReminderEmail: async (p: Record<string, unknown>) => {
    if (mail.failNext) {
      mail.failNext = false;
      throw new Error("Resend is down");
    }
    mail.confirm.push(p);
  },
}));

const remindRoute = await import("./groups/[groupId]/members/[userId]/remind/route");
const cronRoute = await import("./cron/confirm-reminders/route");

beforeEach(async () => {
  await resetDb();
  mail.handle.length = 0;
  mail.confirm.length = 0;
  mail.failNext = false;
  vi.stubEnv("CRON_SECRET", "test-cron-secret");
});
afterEach(() => vi.unstubAllEnvs());

/** Blair owes Alex $20; Alex has no way to get paid. Casey is owed nothing. */
async function scenario() {
  const alex = await makeUser({ name: "Alex" });
  const blair = await makeUser({ name: "Blair" });
  const casey = await makeUser({ name: "Casey" });
  const group = await makeGroup(alex.id, [blair.id, casey.id], { name: "Lake house", manualSettlementMode: "payment_app" });
  await makeExpense(group.id, alex.id, { [alex.id]: 2000, [blair.id]: 2000 });
  return { alex, blair, casey, group };
}
const remind = (as: string, groupId: string, userId: string) =>
  call(remindRoute.POST, { as, params: { groupId, userId }, body: {} });

describe("Remind them", () => {
  it("emails the person owed, on behalf of the payer, with a link back to the group", async () => {
    const { alex, blair, group } = await scenario();
    const res = await remind(blair.id, group.id, alex.id);
    expect(res).toMatchObject({ status: 200, body: { ok: true } });
    await flushAfterResponse();
    expect(mail.handle).toHaveLength(1);
    expect(mail.handle[0]).toMatchObject({ to: alex.email, recipientName: "Alex", payerName: "Blair", groupName: "Lake house" });
    expect(String(mail.handle[0].accountUrl)).toMatch(new RegExp(`/account\\?return=%2Fgroups%2F${group.id}$`));
  });

  it("sends at most one a day per pair", async () => {
    const { alex, blair, group } = await scenario();
    await remind(blair.id, group.id, alex.id);
    const again = await remind(blair.id, group.id, alex.id);
    expect(again).toMatchObject({ status: 429, body: { error: "You've already reminded Alex today." } });
    await flushAfterResponse();
    expect(mail.handle).toHaveLength(1);
  });

  it("allows another once a day has passed", async () => {
    const { alex, blair, group } = await scenario();
    await remind(blair.id, group.id, alex.id);
    await db.execute(sql`UPDATE handle_reminders SET last_sent_at = now() - interval '25 hours'`);
    expect((await remind(blair.id, group.id, alex.id)).status).toBe(200);
  });

  it("lets only one of two simultaneous taps through", async () => {
    const { alex, blair, group } = await scenario();
    const results = await Promise.all([remind(blair.id, group.id, alex.id), remind(blair.id, group.id, alex.id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 429]);
  });

  it("only lets someone who owes them send it", async () => {
    const { alex, blair, casey, group } = await scenario();
    expect((await remind(casey.id, group.id, alex.id)).status).toBe(400);
    expect((await remind(alex.id, group.id, blair.id)).status).toBe(400);
    expect((await remind(blair.id, group.id, blair.id)).status).toBe(400);
  });

  it("doesn't remind someone who has a way to get paid now", async () => {
    const { alex, blair, group } = await scenario();
    await db.update(users).set({ zelleContact: "alex@example.com" }).where(eq(users.id, alex.id));
    const res = await remind(blair.id, group.id, alex.id);
    expect(res).toMatchObject({ status: 409, body: { error: "Alex has added a way to get paid now. Refresh to pay them." } });
  });

  it("isn't available in a Trust group", async () => {
    const { alex, blair, group } = await scenario();
    await db.update(groups).set({ manualSettlementMode: "trust" }).where(eq(groups.id, group.id));
    expect((await remind(blair.id, group.id, alex.id)).status).toBe(409);
  });

  it("answers outsiders, and reminders to non-members, with 404", async () => {
    const { alex, group } = await scenario();
    const outsider = await makeUser();
    expect((await remind(outsider.id, group.id, alex.id)).status).toBe(404);
    expect((await remind(alex.id, group.id, outsider.id)).status).toBe(404);
  });
});

describe("the daily confirmation reminder", () => {
  const run = (auth?: string) =>
    cronRoute.GET(new Request("http://test/api/cron/confirm-reminders", { headers: auth ? { authorization: auth } : {} }), {});

  async function claimAgedDays(days: number, status = "awaiting_confirmation") {
    const s = await scenario();
    const row = await insertSettlement({
      groupId: s.group.id,
      fromUser: s.blair.id,
      toUser: s.alex.id,
      amountCents: 2000,
      method: "payment_app",
      paymentApp: "venmo",
      status,
      ...(status === "awaiting_confirmation" ? {} : { resolvedBy: s.alex.id, resolvedAt: new Date() }),
    });
    await db.execute(sql`UPDATE settlements SET created_at = now() - ${`${days} days`}::interval WHERE id = ${row.id}`);
    return { ...s, row };
  }

  it("can't be run without the secret, and says nothing when the secret is wrong", async () => {
    await claimAgedDays(4);
    expect((await run()).status).toBe(404);
    expect((await run("Bearer wrong")).status).toBe(404);
    expect((await run("test-cron-secret")).status).toBe(404);
    expect(mail.confirm).toEqual([]);
  });

  it("refuses to run at all when no secret is configured", async () => {
    vi.stubEnv("CRON_SECRET", "");
    expect((await run("Bearer ")).status).toBe(503);
  });

  it("reminds the payee once about a payment waiting more than three days", async () => {
    const { alex, row } = await claimAgedDays(4);
    const res = await run("Bearer test-cron-secret");
    expect(await res.json()).toEqual({ reminded: 1, failed: 0 });
    expect(mail.confirm).toHaveLength(1);
    expect(mail.confirm[0]).toMatchObject({ to: alex.email, payerName: "Blair", amount: "$20.00", appName: "Venmo", settlementId: row.id });
    // A second run the next day sends nothing more.
    expect(await (await run("Bearer test-cron-secret")).json()).toEqual({ reminded: 0, failed: 0 });
    expect(mail.confirm).toHaveLength(1);
  });

  it("leaves younger payments, and resolved ones, alone", async () => {
    await claimAgedDays(2);
    await claimAgedDays(10, "succeeded");
    await claimAgedDays(10, "declined");
    expect(await (await run("Bearer test-cron-secret")).json()).toEqual({ reminded: 0, failed: 0 });
  });

  it("keeps going when one email fails, and doesn't retry it", async () => {
    await claimAgedDays(5);
    await claimAgedDays(4);
    mail.failNext = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await (await run("Bearer test-cron-secret")).json()).toEqual({ reminded: 1, failed: 1 });
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/@/);
    errors.mockRestore();
    const marked = await db.select().from(settlements).where(sql`reminder_sent_at IS NOT NULL`);
    expect(marked).toHaveLength(2);
  });
});
