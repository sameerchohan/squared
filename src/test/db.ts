import { sql } from "drizzle-orm";
import { onTestFinished } from "vitest";
import { db } from "@/db";
import { groupMembers, groups, settlements, users } from "@/db/schema";

/** Empties every application table. Called before each test. */
export async function resetDb() {
  await db.execute(sql`
    TRUNCATE TABLE
      stripe_events, settlements, expense_guest_shares, group_guests,
      expense_shares, expenses, group_members, groups, users
    RESTART IDENTITY CASCADE
  `);
}

let counter = 0;

export async function makeUser(overrides: Partial<typeof users.$inferInsert> = {}) {
  counter += 1;
  const [user] = await db
    .insert(users)
    .values({
      email: `user${counter}-${Date.now()}@test.squared`,
      name: `User ${counter}`,
      // Not a real hash: these tests never sign in through the password path.
      passwordHash: "x",
      ...overrides,
    })
    .returning();
  return user;
}

export async function makeGroup(
  createdBy: string,
  memberIds: string[],
  overrides: Partial<typeof groups.$inferInsert> = {}
) {
  const [group] = await db
    .insert(groups)
    .values({ name: "Trip", createdBy, ...overrides })
    .returning();
  await db
    .insert(groupMembers)
    .values([...new Set([createdBy, ...memberIds])].map((userId) => ({ groupId: group.id, userId })));
  return group;
}

export async function insertSettlement(values: typeof settlements.$inferInsert) {
  const [row] = await db.insert(settlements).values(values).returning();
  return row;
}

/**
 * The Postgres error code a failed statement raised, read through drizzle's
 * wrapper the way the app's own isUniqueViolation does.
 */
export async function pgCode(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const cause = (error as { cause?: { code?: string } }).cause;
    return cause?.code ?? (error as { code?: string }).code;
  }
}

/** The name of the constraint a failed statement violated. */
export async function violatedConstraint(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    const cause = (error as { cause?: { constraint?: string } }).cause;
    return cause?.constraint ?? (error as { constraint?: string }).constraint;
  }
}

/** An expense paid by `paidBy`, owed in the given amounts. */
export async function makeExpense(
  groupId: string,
  paidBy: string,
  owed: Record<string, number>
) {
  const { expenses, expenseShares } = await import("@/db/schema");
  const amountCents = Object.values(owed).reduce((a, b) => a + b, 0);
  const [expense] = await db
    .insert(expenses)
    .values({ groupId, paidBy, description: "Dinner", amountCents, splitType: "exact" })
    .returning();
  await db.insert(expenseShares).values(
    Object.entries(owed).map(([userId, owedCents]) => ({ expenseId: expense.id, userId, owedCents }))
  );
  return expense;
}

/**
 * A transaction on its own connection, held open until `release` is called,
 * for tests that need a request to run while something else holds a lock.
 * Promise.all over two requests usually doesn't overlap them at all, so a
 * race test built on it can pass for the wrong reason; this one can't.
 */
export async function holdTransaction() {
  const { Pool } = await import("pg");
  const { withoutSslMode } = await import("@/db");
  const pool = new Pool({
    connectionString: withoutSslMode(process.env.DATABASE_URL),
    ssl: process.env.PGSSLMODE === "disable" ? false : { rejectUnauthorized: true },
    max: 1,
  });
  const client = await pool.connect();
  await client.query("BEGIN");
  let open = true;
  const release = async (commit = true) => {
    if (!open) return;
    open = false;
    await client.query(commit ? "COMMIT" : "ROLLBACK");
    client.release();
    await pool.end();
  };
  // If the test fails before releasing it, roll back anyway: a transaction
  // left open would hold its locks and hang every test after it.
  onTestFinished(() => release(false));
  return {
    query: (text: string, values?: unknown[]) => client.query(text, values),
    release,
  };
}

/**
 * Waits until Postgres shows some session blocked on a lock it hasn't been
 * granted, i.e. a request really is queued behind the held transaction.
 * Asking Postgres rather than timing it: against a remote database a few
 * round trips can take longer than any fixed delay, and a timing-based check
 * passes whether or not the request actually waited.
 */
export async function someoneIsBlocked(timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted`
    );
    if (rows[0].n > 0) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}
