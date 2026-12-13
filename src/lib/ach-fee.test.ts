import { describe, expect, it } from "vitest";
import { ACH_FEE_CAP_CENTS, ACH_RATE_BPS, achGrossUp, stripeAchFee } from "./ach-fee";

// The invariant the whole fee exists to protect: you're owed $50, you get
// $50. The payer is charged debt + fee, Stripe takes its cut of that total,
// and what's left for the recipient must cover the debt.
const coversDebt = (debt: number, total: number) => total - stripeAchFee(total) >= debt;

describe("stripeAchFee", () => {
  it("is 0.8%, rounded up to the cent", () => {
    expect(ACH_RATE_BPS).toBe(80);
    expect(stripeAchFee(100)).toBe(1); // 0.8 -> 1
    expect(stripeAchFee(6000)).toBe(48);
    expect(stripeAchFee(6001)).toBe(49); // 48.008 -> 49
    expect(stripeAchFee(12_500)).toBe(100);
  });

  it("is capped at $5.00", () => {
    expect(ACH_FEE_CAP_CENTS).toBe(500);
    expect(stripeAchFee(62_375)).toBe(499); // exactly 499.000
    expect(stripeAchFee(62_376)).toBe(500); // 499.008 -> 500
    expect(stripeAchFee(62_500)).toBe(500); // exactly 500.000
    expect(stripeAchFee(10_000_000)).toBe(500);
  });
});

describe("achGrossUp", () => {
  it("charges $1.00 + $0.01", () => {
    expect(achGrossUp(100)).toEqual({ totalCents: 101, feeCents: 1 });
  });

  it("charges $60.00 + $0.49 = $60.49", () => {
    expect(achGrossUp(6000)).toEqual({ totalCents: 6049, feeCents: 49 });
    // $60.48 wouldn't do: Stripe would take 49 and leave $59.99.
    expect(coversDebt(6000, 6048)).toBe(false);
  });

  it("charges the largest debt + exactly $5.00", () => {
    expect(achGrossUp(99_999_999)).toEqual({ totalCents: 100_000_499, feeCents: 500 });
  });

  describe("around the cap", () => {
    // Totals up to 62,375 pay the percentage (at most 499); from 62,376 on,
    // Stripe takes the flat 500. Both 62,375 and 62,376 leave 61,876 for the
    // recipient, so 61,876 is the last debt below the cap.
    it("charges the percentage just under the cap", () => {
      expect(achGrossUp(61_875)).toEqual({ totalCents: 62_374, feeCents: 499 });
      expect(achGrossUp(61_876)).toEqual({ totalCents: 62_375, feeCents: 499 });
    });

    it("charges exactly the cap from the first debt past it", () => {
      expect(achGrossUp(61_877)).toEqual({ totalCents: 62_377, feeCents: 500 });
      expect(achGrossUp(61_878)).toEqual({ totalCents: 62_378, feeCents: 500 });
    });

    it("charges exactly the cap far past it", () => {
      for (const debt of [100_000, 1_000_000, 50_000_000]) {
        expect(achGrossUp(debt)).toEqual({ totalCents: debt + 500, feeCents: 500 });
      }
    });
  });

  it("never asks for more than the cap", () => {
    for (let debt = 1; debt <= 200_000; debt += 997) {
      expect(achGrossUp(debt).feeCents).toBeLessThanOrEqual(500);
    }
  });

  // The property, over a sweep of every cent up to past the cap and a spread
  // of large values: the total covers the debt, and one cent less wouldn't.
  it("always charges the smallest total that leaves the recipient the whole debt", () => {
    const debts: number[] = [];
    for (let d = 1; d <= 70_000; d++) debts.push(d);
    for (let d = 70_000; d <= 99_999_999; d = Math.floor(d * 1.37) + 11) debts.push(d);
    debts.push(99_999_999);
    // Checked in plain code and asserted once: 70,000 expect() calls cost
    // more than the arithmetic they check.
    const wrong: string[] = [];
    for (const debt of debts) {
      const { totalCents, feeCents } = achGrossUp(debt);
      if (totalCents - debt !== feeCents) wrong.push(`${debt}: fee doesn't add up`);
      if (!coversDebt(debt, totalCents)) wrong.push(`${debt}: total doesn't cover the debt`);
      if (coversDebt(debt, totalCents - 1)) wrong.push(`${debt}: one cent less would do`);
      if (!Number.isInteger(totalCents) || !Number.isInteger(feeCents)) wrong.push(`${debt}: not whole cents`);
    }
    expect(wrong).toEqual([]);
    expect(debts.length).toBeGreaterThan(70_000);
  });

  it.each([0, -1, 1.5, 100_000_000, Number.NaN, Number.POSITIVE_INFINITY])("refuses a debt of %s", (debt) => {
    expect(() => achGrossUp(debt)).toThrow(RangeError);
  });
});
