import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import { beforeEach, describe, expect, it } from "vitest";
import { db, withoutSslMode } from "@/db";
import { groups, settlements, users } from "@/db/schema";
import { isUniqueViolation } from "@/server/errors";
import {
  insertSettlement,
  makeGroup,
  makeUser,
  pgCode,
  resetDb,
  violatedConstraint,
} from "@/test/db";

// The database is the last line of defence for these invariants: a bug in a
// route, a hand-written query or a half-deployed old build can't store a
// state the app would misread. Every check is asserted by the constraint
// name, so a test can't pass because some other rule happened to fail.

beforeEach(resetDb);

async function pair() {
  const a = await makeUser();
  const b = await makeUser();
  const group = await makeGroup(a.id, [b.id]);
  return { a, b, group };
}

const now = () => new Date();

describe("groups: settlement settings", () => {
  it("makes an existing-style insert Trust-only, ACH off", async () => {
    const owner = await makeUser();
    const [g] = await db.insert(groups).values({ name: "Old", createdBy: owner.id }).returning();
    expect(g.manualSettlementMode).toBe("trust");
    expect(g.achEnabled).toBe(false);
  });

  it("accepts every valid combination", async () => {
    const owner = await makeUser();
    for (const [mode, ach] of [
      ["payment_app", false],
      ["trust", false],
      ["none", true],
      ["payment_app", true],
      ["trust", true],
    ] as const) {
      await expect(
        db.insert(groups).values({ name: mode, createdBy: owner.id, manualSettlementMode: mode, achEnabled: ach })
      ).resolves.toBeDefined();
    }
  });

  it("refuses a group with no way to settle up", async () => {
    const owner = await makeUser();
    expect(
      await violatedConstraint(
        db.insert(groups).values({ name: "x", createdBy: owner.id, manualSettlementMode: "none", achEnabled: false })
      )
    ).toBe("groups_has_settlement_option_check");
  });

  it("refuses an unknown mode", async () => {
    const owner = await makeUser();
    expect(
      await violatedConstraint(
        db.insert(groups).values({ name: "x", createdBy: owner.id, manualSettlementMode: "both" })
      )
    ).toBe("groups_manual_settlement_mode_check");
  });

  it("refuses switching an ACH-only group's ACH off", async () => {
    const owner = await makeUser();
    const [g] = await db
      .insert(groups)
      .values({ name: "x", createdBy: owner.id, manualSettlementMode: "none", achEnabled: true })
      .returning();
    expect(
      await violatedConstraint(db.update(groups).set({ achEnabled: false }).where(eq(groups.id, g.id)))
    ).toBe("groups_has_settlement_option_check");
  });
});

describe("users: payment handles", () => {
  it("accepts well-formed handles", async () => {
    const u = await makeUser({
      venmoUsername: "Sameer-Chohan_1",
      cashappCashtag: "sameer",
      phoneE164: "+12815550123",
      zelleContact: "sameer@example.com",
      preferredPaymentApp: "venmo",
    });
    expect(u.venmoUsername).toBe("Sameer-Chohan_1");
  });

  it("leaves every handle empty by default", async () => {
    const u = await makeUser();
    expect([u.venmoUsername, u.cashappCashtag, u.phoneE164, u.zelleContact, u.preferredPaymentApp]).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  it.each([
    ["@sameer", "leading @ was not stripped"],
    ["abcd", "too short"],
    ["a".repeat(31), "too long"],
    ["has space", "space"],
    ["semi;colon", "punctuation"],
  ])("refuses Venmo username %s (%s)", async (value) => {
    expect(await violatedConstraint(makeUser({ venmoUsername: value }))).toBe("users_venmo_username_check");
  });

  it.each([
    ["$sameer", "leading $ was not stripped"],
    ["1sameer", "starts with a digit"],
    ["a".repeat(21), "too long"],
    ["sam-eer", "hyphen"],
  ])("refuses cashtag %s (%s)", async (value) => {
    expect(await violatedConstraint(makeUser({ cashappCashtag: value }))).toBe("users_cashapp_cashtag_check");
  });

  it.each([
    ["2815550123", "no country code"],
    ["+02815550123", "country code starts with 0"],
    ["+1281555", "too short"],
    ["+1234567890123456", "too long"],
    ["+1 281 555 0123", "spaces"],
    // A regex written as '^\+…' in a TypeScript template loses its backslash
    // on the way to SQL, and '^+' is an invalid Postgres regex: every save
    // would error instead of hitting this constraint (engineering log 37).
    ["1+2815550123", "plus in the wrong place"],
  ])("refuses phone %s (%s)", async (value) => {
    expect(await violatedConstraint(makeUser({ phoneE164: value }))).toBe("users_phone_e164_check");
  });

  it("refuses a Zelle contact that can't be an email or phone", async () => {
    expect(await violatedConstraint(makeUser({ zelleContact: "ab" }))).toBe("users_zelle_contact_check");
    expect(await violatedConstraint(makeUser({ zelleContact: "a".repeat(255) }))).toBe("users_zelle_contact_check");
  });

  it("refuses an unknown preferred app", async () => {
    expect(await violatedConstraint(makeUser({ preferredPaymentApp: "paypal" }))).toBe(
      "users_preferred_payment_app_check"
    );
  });
});

describe("settlements: methods and statuses", () => {
  it("still accepts the inserts the old code makes", async () => {
    const { a, b, group } = await pair();
    // Stripe, relying on the method and status defaults.
    const stripe = await insertSettlement({ groupId: group.id, fromUser: a.id, toUser: b.id, amountCents: 500 });
    expect([stripe.method, stripe.status]).toEqual(["stripe", "pending"]);
    // Trust ("cash"), recorded succeeded.
    const cash = await insertSettlement({
      groupId: group.id,
      fromUser: a.id,
      toUser: b.id,
      amountCents: 500,
      method: "cash",
      status: "succeeded",
    });
    expect(cash.status).toBe("succeeded");
  });

  it("accepts a payment-app settlement awaiting confirmation", async () => {
    const { a, b, group } = await pair();
    const s = await insertSettlement({
      groupId: group.id,
      fromUser: a.id,
      toUser: b.id,
      amountCents: 500,
      method: "payment_app",
      paymentApp: "venmo",
      status: "awaiting_confirmation",
    });
    expect(s.resolvedAt).toBeNull();
  });

  it("requires a payment app on payment_app settlements, and only there", async () => {
    const { a, b, group } = await pair();
    const base = { groupId: group.id, fromUser: a.id, toUser: b.id, amountCents: 500 };
    expect(
      await violatedConstraint(
        insertSettlement({ ...base, method: "payment_app", status: "awaiting_confirmation" })
      )
    ).toBe("settlements_payment_app_matches_method_check");
    expect(
      await violatedConstraint(
        insertSettlement({ ...base, method: "cash", status: "succeeded", paymentApp: "venmo" })
      )
    ).toBe("settlements_payment_app_matches_method_check");
    expect(
      await violatedConstraint(
        insertSettlement({ ...base, method: "payment_app", paymentApp: "paypal", status: "awaiting_confirmation" })
      )
    ).toBe("settlements_payment_app_check");
  });

  it("keeps awaiting_confirmation, declined and canceled to payment apps", async () => {
    const { a, b, group } = await pair();
    for (const status of ["awaiting_confirmation", "declined", "canceled"]) {
      for (const method of ["stripe", "cash"]) {
        const extra =
          status === "awaiting_confirmation" ? {} : { resolvedBy: a.id, resolvedAt: now() };
        expect(
          await violatedConstraint(
            insertSettlement({ groupId: group.id, fromUser: a.id, toUser: b.id, amountCents: 1, method, status, ...extra })
          ),
          `${method} / ${status}`
        ).toMatch(/^settlements_(confirmation_statuses|resolution)_check$/);
      }
    }
  });

  it("keeps payment-app settlements out of Stripe's statuses", async () => {
    const { a, b, group } = await pair();
    for (const status of ["pending", "processing", "failed", "reversed"]) {
      const code = await violatedConstraint(
        insertSettlement({
          groupId: group.id,
          fromUser: a.id,
          toUser: b.id,
          amountCents: 1,
          method: "payment_app",
          paymentApp: "venmo",
          status,
        })
      );
      expect(code, status).toMatch(/^settlements_(payment_app_status|reversed)_check$/);
    }
  });

  it("allows reversal only on Stripe settlements", async () => {
    const { a, b, group } = await pair();
    const base = { groupId: group.id, fromUser: a.id, toUser: b.id, amountCents: 1, status: "reversed" };
    await expect(insertSettlement({ ...base, method: "stripe" })).resolves.toBeDefined();
    expect(await violatedConstraint(insertSettlement({ ...base, method: "cash" }))).toBe("settlements_reversed_check");
  });

  it("refuses an unknown status or method", async () => {
    const { a, b, group } = await pair();
    const base = { groupId: group.id, fromUser: a.id, toUser: b.id, amountCents: 1 };
    expect(await violatedConstraint(insertSettlement({ ...base, status: "refunded" }))).toBe("settlements_status_check");
    expect(await violatedConstraint(insertSettlement({ ...base, method: "paypal" }))).toBe("settlements_method_check");
  });

  it("keeps fees and payment method types to Stripe, and fees non-negative", async () => {
    const { a, b, group } = await pair();
    const base = { groupId: group.id, fromUser: a.id, toUser: b.id, amountCents: 6000 };
    await expect(
      insertSettlement({ ...base, method: "stripe", feeCents: 49, stripePaymentMethodType: "us_bank_account" })
    ).resolves.toBeDefined();
    expect(
      await violatedConstraint(insertSettlement({ ...base, method: "cash", status: "succeeded", feeCents: 49 }))
    ).toBe("settlements_stripe_fields_check");
    expect(
      await violatedConstraint(
        insertSettlement({ ...base, method: "cash", status: "succeeded", stripePaymentMethodType: "card" })
      )
    ).toBe("settlements_stripe_fields_check");
    expect(await violatedConstraint(insertSettlement({ ...base, method: "stripe", feeCents: -1 }))).toBe(
      "settlements_fee_non_negative_check"
    );
  });
});

describe("settlements: resolution record", () => {
  async function awaiting() {
    const { a, b, group } = await pair();
    const s = await insertSettlement({
      groupId: group.id,
      fromUser: a.id,
      toUser: b.id,
      amountCents: 500,
      method: "payment_app",
      paymentApp: "cashapp",
      status: "awaiting_confirmation",
    });
    return { a, b, s };
  }
  const update = (id: string, values: Partial<typeof settlements.$inferInsert>) =>
    db.update(settlements).set(values).where(eq(settlements.id, id));

  it("records who confirmed and when", async () => {
    const { b, s } = await awaiting();
    await expect(update(s.id, { status: "succeeded", resolvedBy: b.id, resolvedAt: now() })).resolves.toBeDefined();
  });

  it("refuses leaving awaiting_confirmation without saying who resolved it", async () => {
    const { s } = await awaiting();
    for (const status of ["succeeded", "declined", "canceled"]) {
      expect(await violatedConstraint(update(s.id, { status })), status).toBe("settlements_resolution_check");
    }
  });

  it("refuses a resolver without a time, or a time without a resolver", async () => {
    const { b, s } = await awaiting();
    expect(await violatedConstraint(update(s.id, { status: "succeeded", resolvedBy: b.id }))).toBe(
      "settlements_resolution_check"
    );
    expect(await violatedConstraint(update(s.id, { status: "succeeded", resolvedAt: now() }))).toBe(
      "settlements_resolution_check"
    );
  });

  it("refuses a resolution on something still awaiting confirmation", async () => {
    const { b, s } = await awaiting();
    expect(await violatedConstraint(update(s.id, { resolvedBy: b.id, resolvedAt: now() }))).toBe(
      "settlements_resolution_check"
    );
  });

  it("refuses resolution fields on other methods", async () => {
    const { a, b, group } = await pair();
    expect(
      await violatedConstraint(
        insertSettlement({
          groupId: group.id,
          fromUser: a.id,
          toUser: b.id,
          amountCents: 1,
          method: "cash",
          status: "succeeded",
          resolvedBy: a.id,
          resolvedAt: now(),
        })
      )
    ).toBe("settlements_resolution_check");
  });

  it("keeps a decline reason to declined settlements, at most 200 characters", async () => {
    const { b, s } = await awaiting();
    const declined = { status: "declined", resolvedBy: b.id, resolvedAt: now() };
    expect(await violatedConstraint(update(s.id, { ...declined, declineReason: "x".repeat(201) }))).toBe(
      "settlements_decline_reason_check"
    );
    expect(
      await violatedConstraint(update(s.id, { status: "succeeded", resolvedBy: b.id, resolvedAt: now(), declineReason: "no" }))
    ).toBe("settlements_decline_reason_check");
    await expect(update(s.id, { ...declined, declineReason: "x".repeat(200) })).resolves.toBeDefined();
  });

  it("counts characters, not bytes, toward the 200", async () => {
    const { b, s } = await awaiting();
    await expect(
      update(s.id, { status: "declined", resolvedBy: b.id, resolvedAt: now(), declineReason: "💸".repeat(200) })
    ).resolves.toBeDefined();
  });
});

describe("settlements: one open payment-app claim per pair", () => {
  async function claim(groupId: string, from: string, to: string) {
    return insertSettlement({
      groupId,
      fromUser: from,
      toUser: to,
      amountCents: 100,
      method: "payment_app",
      paymentApp: "venmo",
      status: "awaiting_confirmation",
    });
  }

  it("refuses a second open claim from the same payer to the same payee", async () => {
    const { a, b, group } = await pair();
    await claim(group.id, a.id, b.id);
    expect(await violatedConstraint(claim(group.id, a.id, b.id))).toBe("settlements_one_open_payment_app_idx");
  });

  it("is recognised by the app's own unique-violation check", async () => {
    const { a, b, group } = await pair();
    await claim(group.id, a.id, b.id);
    let caught: unknown;
    try {
      await claim(group.id, a.id, b.id);
    } catch (error) {
      caught = error;
    }
    expect(isUniqueViolation(caught)).toBe(true);
  });

  it("allows the other direction, another pair, and another group", async () => {
    const { a, b, group } = await pair();
    const c = await makeUser();
    const other = await makeGroup(a.id, [b.id]);
    await claim(group.id, a.id, b.id);
    await expect(claim(group.id, b.id, a.id)).resolves.toBeDefined();
    await expect(claim(group.id, a.id, c.id)).resolves.toBeDefined();
    await expect(claim(other.id, a.id, b.id)).resolves.toBeDefined();
  });

  it("allows a new claim once the open one is resolved", async () => {
    const { a, b, group } = await pair();
    for (const [status, resolver] of [
      ["succeeded", b.id],
      ["declined", b.id],
      ["canceled", a.id],
    ] as const) {
      const open = await claim(group.id, a.id, b.id);
      await db
        .update(settlements)
        .set({ status, resolvedBy: resolver, resolvedAt: now() })
        .where(eq(settlements.id, open.id));
    }
    await expect(claim(group.id, a.id, b.id)).resolves.toBeDefined();
  });

  it("lets only one of two simultaneous claims through", async () => {
    const { a, b, group } = await pair();
    // Two separate connections, each holding its insert open in a
    // transaction, so the second really does run while the first is
    // uncommitted: the index has to make it wait and then refuse it.
    const pool = new Pool({
      connectionString: withoutSslMode(process.env.DATABASE_URL),
      ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true },
      max: 2,
    });
    const insert = `INSERT INTO settlements (group_id, from_user, to_user, amount_cents, method, payment_app, status)
                    VALUES ($1, $2, $3, 100, 'payment_app', 'venmo', 'awaiting_confirmation')`;
    const first = await pool.connect();
    const second = await pool.connect();
    try {
      await first.query("BEGIN");
      await second.query("BEGIN");
      await first.query(insert, [group.id, a.id, b.id]);
      const secondInsert = second.query(insert, [group.id, a.id, b.id]).then(
        () => "inserted",
        (e: { code?: string }) => e.code
      );
      await first.query("COMMIT");
      expect(await secondInsert).toBe("23505");
      await second.query("ROLLBACK");
    } finally {
      first.release();
      second.release();
      await pool.end();
    }
    const [{ n }] = (
      await db.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM settlements WHERE status = 'awaiting_confirmation'`
      )
    ).rows;
    expect(n).toBe(1);
  });

  it("is a real unique violation, not some other failure", async () => {
    const { a, b, group } = await pair();
    await claim(group.id, a.id, b.id);
    expect(await pgCode(claim(group.id, a.id, b.id))).toBe("23505");
  });
});

describe("users and groups survive the new foreign key", () => {
  it("refuses resolved_by pointing at nobody", async () => {
    const { a, b, group } = await pair();
    const s = await insertSettlement({
      groupId: group.id,
      fromUser: a.id,
      toUser: b.id,
      amountCents: 1,
      method: "payment_app",
      paymentApp: "zelle",
      status: "awaiting_confirmation",
    });
    expect(
      await pgCode(
        db
          .update(settlements)
          .set({ status: "succeeded", resolvedBy: "00000000-0000-0000-0000-000000000000", resolvedAt: now() })
          .where(eq(settlements.id, s.id))
      )
    ).toBe("23503");
    // And the user row is otherwise untouched by the handles columns.
    const [row] = await db.select().from(users).where(eq(users.id, a.id));
    expect(row.email).toBe(a.email);
  });
});
