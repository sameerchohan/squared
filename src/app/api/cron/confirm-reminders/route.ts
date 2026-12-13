import { timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { apiHandler, ApiError } from "@/server/errors";
import { sendConfirmReminder } from "@/server/settlement-notify";

const REMIND_AFTER = "3 days";
const BATCH = 100;

function authorized(header: string | null): boolean {
  const secret = process.env.CRON_SECRET;
  // Without a configured secret the job can't be run at all: an open route
  // that emails people is not a default anyone wants.
  if (!secret) throw new ApiError(503, "Reminders aren't configured");
  const expected = Buffer.from(`Bearer ${secret}`);
  const given = Buffer.from(header ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Daily (vercel.json): one email to each payee who still hasn't confirmed a
 * payment-app payment three days after the payer said it was sent.
 *
 * Each payment is marked reminded in the same statement that picks it, before
 * the email goes out. A failed email isn't retried, which is the right side
 * to err on: a missed reminder costs less than a payee getting two, and the
 * payment is still on their group page either way. SKIP LOCKED lets two runs
 * overlap without picking the same payment.
 */
export const GET = apiHandler(async (req) => {
  if (!authorized(req.headers.get("authorization"))) {
    return Response.json({ error: "Not found" }, { status: 404 });
  }

  const { rows } = await db.execute<{ id: string }>(sql`
    UPDATE settlements SET reminder_sent_at = now()
    WHERE id IN (
      SELECT id FROM settlements
      WHERE status = 'awaiting_confirmation'
        AND reminder_sent_at IS NULL
        AND created_at < now() - ${REMIND_AFTER}::interval
      ORDER BY created_at
      LIMIT ${BATCH}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `);

  let failed = 0;
  for (const { id } of rows) {
    try {
      await sendConfirmReminder(id);
    } catch (error) {
      failed += 1;
      console.error(`[cron] confirm reminder for settlement ${id} failed:`, error instanceof Error ? error.message : error);
    }
  }
  return Response.json({ reminded: rows.length - failed, failed });
});
