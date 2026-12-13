import type Stripe from "stripe";
import { eq } from "drizzle-orm";
import { db, type DbTransaction } from "@/db";
import { settlements, stripeEvents, users, type SettlementStatus } from "@/db/schema";
import { canWebhookTransition } from "@/lib/settlement-rules";
import { deriveOnboardingStatus } from "@/lib/stripe-status";
import {
  processEventOnce,
  type IdempotencyDeps,
} from "@/lib/webhook-idempotency";

// Real-database implementation of the idempotency contract: the ledger
// insert and every handler side effect share one transaction, so a failed
// handler rolls the ledger row back and Stripe's retry reprocesses cleanly.
const dbIdempotency: IdempotencyDeps<DbTransaction> = {
  withTransaction: (fn) => db.transaction(fn),
  async recordEventOnce(tx, event) {
    const inserted = await tx
      .insert(stripeEvents)
      .values({ id: event.id, type: event.type })
      .onConflictDoNothing()
      .returning({ id: stripeEvents.id });
    return inserted.length > 0;
  },
};

/** Returns "processed" or "duplicate"; throws to make Stripe retry. */
export function handleStripeEvent(event: Stripe.Event) {
  return processEventOnce(dbIdempotency, event, async (tx) => {
    switch (event.type) {
      case "account.updated":
        await onAccountUpdated(tx, event.data.object);
        break;
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        await onCheckoutCompleted(tx, event.data.object);
        break;
      case "checkout.session.async_payment_failed":
      case "checkout.session.expired":
        await onCheckoutFailed(tx, event.data.object);
        break;
      case "charge.dispute.created":
        await onDisputeCreated(tx, event.data.object);
        break;
      default:
        // Unhandled types are still recorded so redelivery stays cheap.
        break;
    }
  });
}

async function onAccountUpdated(tx: DbTransaction, account: Stripe.Account) {
  await tx
    .update(users)
    .set({
      stripeOnboardingStatus: deriveOnboardingStatus({
        detailsSubmitted: account.details_submitted ?? false,
        chargesEnabled: account.charges_enabled ?? false,
        payoutsEnabled: account.payouts_enabled ?? false,
      }),
    })
    .where(eq(users.stripeAccountId, account.id));
}

/**
 * Moves a settlement to `to`, but only along a transition the rules allow
 * (lib/settlement-rules.ts). Stripe delivers late, out of order and more than
 * once, so an event that would move a settlement backwards, say a
 * completed-but-unpaid arriving after async_payment_succeeded, is recorded
 * and otherwise ignored. The row is locked so two events for one settlement
 * apply one after the other.
 */
async function moveSettlement(
  tx: DbTransaction,
  where: ReturnType<typeof eq>,
  to: SettlementStatus,
  extra: Partial<typeof settlements.$inferInsert> = {}
) {
  // Never overwrite something already known with nothing.
  extra = Object.fromEntries(Object.entries(extra).filter(([, v]) => v !== null && v !== undefined));
  const [row] = await tx
    .select({ id: settlements.id, status: settlements.status })
    .from(settlements)
    .where(where)
    .for("update")
    .limit(1);
  // Not one of ours (another environment sharing the test account, or a
  // session this database never created): recorded, nothing to change.
  if (!row) return null;

  const from = row.status as SettlementStatus;
  if (!canWebhookTransition(from, to)) {
    // The status stays, but what the event says about the payment (its
    // intent id, its method) is still recorded: a later dispute is matched
    // by that intent id, whichever event happened to arrive first.
    if (Object.keys(extra).length > 0) {
      await tx.update(settlements).set({ ...extra, updatedAt: new Date() }).where(eq(settlements.id, row.id));
    }
    return { id: row.id, from, to: from };
  }
  await tx
    .update(settlements)
    .set({ status: to, ...extra, updatedAt: new Date() })
    .where(eq(settlements.id, row.id));
  return { id: row.id, from, to };
}

async function onCheckoutCompleted(
  tx: DbTransaction,
  session: Stripe.Checkout.Session
) {
  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : (session.payment_intent?.id ?? null);

  // Each session offers exactly one payment method (us_bank_account for new
  // settlements, card for old ones), so that is the method used.
  const methods = session.payment_method_types ?? [];
  const stripePaymentMethodType = methods.length === 1 ? methods[0] : null;

  await moveSettlement(
    tx,
    eq(settlements.stripeCheckoutSessionId, session.id),
    // Card payments arrive already paid. ACH arrives unpaid first and flips
    // on async_payment_succeeded, up to about four business days later.
    session.payment_status === "paid" ? "succeeded" : "processing",
    { stripePaymentIntentId: paymentIntentId, stripePaymentMethodType }
  );
}

async function onCheckoutFailed(
  tx: DbTransaction,
  session: Stripe.Checkout.Session
) {
  // Failed is a released status, so the debt goes back into the group's
  // balances.
  await moveSettlement(tx, eq(settlements.stripeCheckoutSessionId, session.id), "failed");
}

/**
 * A disputed charge, which for ACH includes a debit the payer's bank
 * returned after it had cleared. The settlement becomes reversed, which
 * reopens the debt. The money has already gone to the recipient, so on dev
 * the platform absorbs the loss (DECISIONS.md: disputes and reversals).
 */
async function onDisputeCreated(tx: DbTransaction, dispute: Stripe.Dispute) {
  const paymentIntentId =
    typeof dispute.payment_intent === "string"
      ? dispute.payment_intent
      : (dispute.payment_intent?.id ?? null);
  if (!paymentIntentId) return;

  const moved = await moveSettlement(tx, eq(settlements.stripePaymentIntentId, paymentIntentId), "reversed");
  if (moved && moved.to === "reversed") {
    // The id only: no amounts, names or bank details in the log.
    console.warn(`[webhook] settlement ${moved.id} reversed by a dispute; its debt is open again.`);
  }
}
