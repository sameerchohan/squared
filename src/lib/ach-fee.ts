import { MAX_AMOUNT_CENTS } from "./format";

// Stripe ACH Direct Debit: 0.8% of the charged amount, capped at $5.00.
// These must match Stripe's published pricing for US bank account payments
// (stripe.com/pricing), which is also what test mode reports. If Stripe
// changes it, change these two numbers and the tests that pin them.
//
// The payer is charged debt + fee so that, after Stripe's cut, the platform
// keeps exactly the fee and the recipient receives exactly the debt. That is
// the invariant: you're owed $50, you get $50.
export const ACH_RATE_BPS = 80; // 0.8%
export const ACH_FEE_CAP_CENTS = 500;

/** What Stripe takes from a charge of `totalCents`, in whole cents. */
export function stripeAchFee(totalCents: number): number {
  // Integer ceiling of total * 80 / 10,000, without a float in sight.
  const percentage = Math.floor((totalCents * ACH_RATE_BPS + 9_999) / 10_000);
  return Math.min(percentage, ACH_FEE_CAP_CENTS);
}

/**
 * The smallest charge that leaves the whole debt after Stripe's fee.
 *
 * total - fee(total) never goes down as total goes up (each extra cent adds
 * one cent and at most one cent of fee), so walking up from the debt finds
 * the smallest total that covers it. The fee is at most $5, so the walk is
 * at most about 500 steps.
 */
export function achGrossUp(debtCents: number): { totalCents: number; feeCents: number } {
  if (!Number.isSafeInteger(debtCents) || debtCents < 1 || debtCents > MAX_AMOUNT_CENTS) {
    throw new RangeError(`Not a payable debt: ${debtCents} cents`);
  }
  let total = debtCents;
  while (total - stripeAchFee(total) < debtCents) total += 1;
  return { totalCents: total, feeCents: total - debtCents };
}
