import { describe, expect, it } from "vitest";
import { SETTLEMENT_STATUSES } from "@/db/schema";
import {
  COUNTING_SETTLEMENT_STATUSES,
  RELEASED_SETTLEMENT_STATUSES,
  settlementCounts,
  validateSettlement,
} from "./settlement-rules";

// a is owed $10, b owes $6, c owes $4.
const net = new Map([
  ["a", 1000],
  ["b", -600],
  ["c", -400],
]);

describe("validateSettlement", () => {
  it("allows paying exactly what the payer owes", () => {
    expect(validateSettlement(net, "b", "a", 600)).toEqual({ ok: true });
  });

  it("allows a partial payment", () => {
    expect(validateSettlement(net, "b", "a", 100)).toEqual({ ok: true });
  });

  it("rejects paying more than the payer owes", () => {
    const result = validateSettlement(net, "b", "a", 601);
    expect(result.ok).toBe(false);
  });

  it("rejects paying more than the recipient is owed", () => {
    // d owes 500 but a is only owed 300 here.
    const smallCredit = new Map([
      ["a", 300],
      ["d", -500],
      ["e", 200],
    ]);
    expect(validateSettlement(smallCredit, "d", "a", 400).ok).toBe(false);
    expect(validateSettlement(smallCredit, "d", "a", 300)).toEqual({
      ok: true,
    });
  });

  it("rejects a payer who owes nothing", () => {
    expect(validateSettlement(net, "a", "b", 100).ok).toBe(false);
    expect(validateSettlement(net, "unknown", "a", 100).ok).toBe(false);
  });

  it("rejects a recipient who is owed nothing", () => {
    expect(validateSettlement(net, "b", "c", 100).ok).toBe(false);
    expect(validateSettlement(net, "b", "unknown", 100).ok).toBe(false);
  });

  it("rejects self-settlement and non-positive or non-integer amounts", () => {
    expect(validateSettlement(net, "b", "b", 100).ok).toBe(false);
    expect(validateSettlement(net, "b", "a", 0).ok).toBe(false);
    expect(validateSettlement(net, "b", "a", -100).ok).toBe(false);
    expect(validateSettlement(net, "b", "a", 100.5).ok).toBe(false);
  });
});

describe("settlement status classification", () => {
  const counting = new Set<string>(COUNTING_SETTLEMENT_STATUSES);
  const released = new Set<string>(RELEASED_SETTLEMENT_STATUSES);

  // Fails the moment a status is added to SETTLEMENT_STATUSES without
  // deciding whether it still holds the debt.
  it("places every status in exactly one of counting or released", () => {
    for (const status of SETTLEMENT_STATUSES) {
      expect(
        Number(counting.has(status)) + Number(released.has(status)),
        `status "${status}" must be classified exactly once`
      ).toBe(1);
    }
    expect(counting.size + released.size).toBe(SETTLEMENT_STATUSES.length);
  });

  it("names no status that doesn't exist", () => {
    for (const status of [...counting, ...released]) {
      expect(SETTLEMENT_STATUSES).toContain(status);
    }
  });

  it("holds the debt while a payment is in flight", () => {
    expect(settlementCounts("pending")).toBe(true);
    expect(settlementCounts("processing")).toBe(true);
    expect(settlementCounts("awaiting_confirmation")).toBe(true);
    expect(settlementCounts("succeeded")).toBe(true);
  });

  it("gives the debt back when a payment doesn't happen or is undone", () => {
    expect(settlementCounts("failed")).toBe(false);
    expect(settlementCounts("declined")).toBe(false);
    expect(settlementCounts("canceled")).toBe(false);
    expect(settlementCounts("reversed")).toBe(false);
  });
});
