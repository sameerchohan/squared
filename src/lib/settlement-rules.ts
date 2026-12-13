import type { SettlementMethod, SettlementStatus } from "@/db/schema";

// Settlements in these states no longer hold any part of a debt: the debt is
// back in the group's balances.
export const RELEASED_SETTLEMENT_STATUSES = [
  "failed",
  "declined",
  "canceled",
  "reversed",
] as const satisfies readonly SettlementStatus[];

// These count against the debt, including the in-flight states (pending,
// processing, awaiting_confirmation). Counting those reserves the debt, so it
// can't be paid twice while one payment is still on its way.
//
// Both lists are spelled out rather than one being "everything else", so a
// status added later has to be placed in one of them on purpose. A test fails
// until it is.
export const COUNTING_SETTLEMENT_STATUSES = [
  "pending",
  "processing",
  "awaiting_confirmation",
  "succeeded",
] as const satisfies readonly SettlementStatus[];

/** Whether a settlement in this state still counts against the debt. */
export function settlementCounts(status: SettlementStatus): boolean {
  return !(RELEASED_SETTLEMENT_STATUSES as readonly string[]).includes(status);
}

// Server-side settlement validation. The client proposes (recipient, amount),
// but the source of truth is the group's net balances computed fresh from the
// database — inside the same advisory-locked transaction that inserts the
// settlement, so concurrent attempts can't double-spend a debt.

export type SettlementCheck =
  | { ok: true }
  | { ok: false; reason: string };

/**
 * A settlement from `fromUser` to `toUser` is valid when the payer actually
 * owes money, the recipient is actually owed money, and the amount exceeds
 * neither side. Capping at min(debt, credit) preserves the group's zero-sum
 * invariant: no payer can end up net-positive and no recipient net-negative
 * because of a settlement.
 */
export function validateSettlement(
  net: Map<string, number>,
  fromUser: string,
  toUser: string,
  amountCents: number
): SettlementCheck {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {
    return { ok: false, reason: "Amount must be a positive number of cents" };
  }
  if (fromUser === toUser) {
    return { ok: false, reason: "You can't settle up with yourself" };
  }

  const payerDebt = -(net.get(fromUser) ?? 0);
  if (payerDebt <= 0) {
    return { ok: false, reason: "You don't owe anything in this group" };
  }

  const recipientCredit = net.get(toUser) ?? 0;
  if (recipientCredit <= 0) {
    return { ok: false, reason: "That member isn't owed anything" };
  }

  const maxPayable = Math.min(payerDebt, recipientCredit);
  if (amountCents > maxPayable) {
    return {
      ok: false,
      reason: `Amount exceeds what can be settled between you (max ${maxPayable} cents)`,
    };
  }

  return { ok: true };
}

export type ResolveAction =
  | { type: "confirm" }
  | { type: "decline"; reason?: string | null }
  | { type: "cancel" };

export type TransitionResult =
  | { ok: true; value: { status: SettlementStatus; declineReason: string | null } }
  | { ok: false; code: "forbidden" | "conflict" | "invalid"; reason: string };

export const DECLINE_REASON_MAX = 200;

const ALREADY: Partial<Record<SettlementStatus, string>> = {
  succeeded: "This payment was already confirmed.",
  declined: "This payment was already declined.",
  canceled: "This payment was already canceled.",
};

/**
 * What happens to a payment-app settlement when one of the two people on it
 * acts. Only the payee can say the money arrived or didn't; only the payer
 * can withdraw the claim. The person who'd be out of pocket if the payment
 * never happened is the one who decides it did.
 *
 * Whoever isn't on the payment is refused before anything else, so the
 * answer to an outsider says nothing about the payment's state. A party
 * acting on a payment that's no longer waiting gets "conflict", which is what
 * a double-tapped Got it produces.
 */
export function transitionSettlement(
  settlement: {
    status: SettlementStatus | string;
    method: SettlementMethod | string;
    fromUser: string;
    toUser: string;
  },
  actorId: string,
  action: ResolveAction
): TransitionResult {
  const isPayer = actorId === settlement.fromUser;
  const isPayee = actorId === settlement.toUser;
  if (!isPayer && !isPayee) {
    return { ok: false, code: "forbidden", reason: "Only the two people on this payment can change it." };
  }

  if (settlement.method !== "payment_app") {
    return { ok: false, code: "conflict", reason: "This payment isn't confirmed by hand." };
  }
  if (settlement.status !== "awaiting_confirmation") {
    return {
      ok: false,
      code: "conflict",
      reason: ALREADY[settlement.status as SettlementStatus] ?? "This payment isn't waiting for confirmation.",
    };
  }

  switch (action.type) {
    case "confirm":
      if (!isPayee) {
        return { ok: false, code: "forbidden", reason: "Only the person being paid can confirm it arrived." };
      }
      return { ok: true, value: { status: "succeeded", declineReason: null } };
    case "decline": {
      if (!isPayee) {
        return { ok: false, code: "forbidden", reason: "Only the person being paid can say it didn't arrive." };
      }
      const reason = (action.reason ?? "").trim();
      if (Array.from(reason).length > DECLINE_REASON_MAX) {
        return { ok: false, code: "invalid", reason: `Keep the reason to ${DECLINE_REASON_MAX} characters.` };
      }
      return { ok: true, value: { status: "declined", declineReason: reason || null } };
    }
    case "cancel":
      if (!isPayer) {
        return { ok: false, code: "forbidden", reason: "Only the person paying can cancel it." };
      }
      return { ok: true, value: { status: "canceled", declineReason: null } };
  }
}

// The only moves a Stripe webhook may make. Stripe can deliver events late,
// out of order and more than once, so anything not listed (a final status
// going back to processing, or the same status again) is refused, and the
// handler leaves the row as it is.
const WEBHOOK_TRANSITIONS: ReadonlySet<string> = new Set([
  "pending>processing",
  "pending>succeeded",
  "pending>failed",
  "processing>succeeded",
  "processing>failed",
  // A returned ACH debit or a dispute, after the money had cleared.
  "succeeded>reversed",
]);

export function canWebhookTransition(from: SettlementStatus, to: SettlementStatus): boolean {
  return WEBHOOK_TRANSITIONS.has(`${from}>${to}`);
}
