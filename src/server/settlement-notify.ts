import { eq } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import { groups, settlements, users, type PaymentApp } from "@/db/schema";
import { formatCents } from "@/lib/format";
import { APP_NAMES } from "@/lib/payment-handles";
import { appUrl } from "./config";
import { runAfterResponse } from "./background";
import { sendConfirmReminderEmail, sendHandleReminderEmail, sendPaymentClaimEmail, sendPaymentDeclinedEmail } from "./mailer";

// Emails about a payment-app settlement, sent after the response so a slow
// or failing mail provider never fails the request. They take only a
// settlement id and read everything else fresh, so no name, address or
// handle sits in a closure or a log line.

const payer = alias(users, "payer");
const payee = alias(users, "payee");

async function loadForEmail(settlementId: string) {
  const [row] = await db
    .select({
      groupId: groups.id,
      groupName: groups.name,
      amountCents: settlements.amountCents,
      paymentApp: settlements.paymentApp,
      declineReason: settlements.declineReason,
      payerName: payer.name,
      payerEmail: payer.email,
      payeeName: payee.name,
      payeeEmail: payee.email,
    })
    .from(settlements)
    .innerJoin(groups, eq(groups.id, settlements.groupId))
    .innerJoin(payer, eq(payer.id, settlements.fromUser))
    .innerJoin(payee, eq(payee.id, settlements.toUser))
    .where(eq(settlements.id, settlementId))
    .limit(1);
  if (!row || !row.paymentApp) return null;
  return {
    ...row,
    amount: formatCents(row.amountCents),
    appName: APP_NAMES[row.paymentApp as PaymentApp],
    groupUrl: `${appUrl()}/groups/${row.groupId}`,
  };
}

/** Tell the payee someone says they've paid them. */
export function notifyPaymentClaim(settlementId: string): void {
  runAfterResponse(`payment-claim email settlement=${settlementId}`, async () => {
    const s = await loadForEmail(settlementId);
    if (!s) return;
    await sendPaymentClaimEmail({
      to: s.payeeEmail,
      payeeName: s.payeeName,
      payerName: s.payerName,
      amount: s.amount,
      appName: s.appName,
      groupName: s.groupName,
      groupUrl: s.groupUrl,
      settlementId,
    });
  });
}

/** Tell the payer the payee says it never arrived. */
export function notifyPaymentDeclined(settlementId: string): void {
  runAfterResponse(`payment-declined email settlement=${settlementId}`, async () => {
    const s = await loadForEmail(settlementId);
    if (!s) return;
    await sendPaymentDeclinedEmail({
      to: s.payerEmail,
      payerName: s.payerName,
      payeeName: s.payeeName,
      amount: s.amount,
      appName: s.appName,
      groupName: s.groupName,
      groupUrl: s.groupUrl,
      reason: s.declineReason,
      settlementId,
    });
  });
}

/** The one reminder a payee gets about a payment they haven't confirmed. Awaited: the caller is the daily job. */
export async function sendConfirmReminder(settlementId: string): Promise<void> {
  const s = await loadForEmail(settlementId);
  if (!s) return;
  await sendConfirmReminderEmail({
    to: s.payeeEmail,
    payeeName: s.payeeName,
    payerName: s.payerName,
    amount: s.amount,
    appName: s.appName,
    groupName: s.groupName,
    groupUrl: s.groupUrl,
    settlementId,
  });
}

/** Ask a member to add a way to get paid, on behalf of someone who owes them. */
export function notifyHandleReminder(groupId: string, fromUser: string, toUser: string): void {
  runAfterResponse(`handle-reminder email group=${groupId}`, async () => {
    const [row] = await db
      .select({
        groupName: groups.name,
        payerName: payer.name,
        recipientName: payee.name,
        recipientEmail: payee.email,
      })
      .from(groups)
      .innerJoin(payer, eq(payer.id, fromUser))
      .innerJoin(payee, eq(payee.id, toUser))
      .where(eq(groups.id, groupId))
      .limit(1);
    if (!row) return;
    await sendHandleReminderEmail({
      to: row.recipientEmail,
      recipientName: row.recipientName,
      payerName: row.payerName,
      groupName: row.groupName,
      accountUrl: `${appUrl()}/account?return=${encodeURIComponent(`/groups/${groupId}`)}`,
      logLabel: `handle-reminder group=${groupId}`,
    });
  });
}
