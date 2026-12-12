import { describe, expect, it } from "vitest";
import {
  canUse,
  effectiveOptions,
  optionsFromSettings,
  parseSettlementOptions,
  type SettlementOption,
} from "./settlement-modes";

const ON = { stripeAvailable: true };
const OFF = { stripeAvailable: false };

// Every subset of the three options, the empty one included.
const SUBSETS: SettlementOption[][] = [
  [],
  ["payment_app"],
  ["trust"],
  ["ach"],
  ["payment_app", "trust"],
  ["payment_app", "ach"],
  ["trust", "ach"],
  ["payment_app", "trust", "ach"],
];

describe("parseSettlementOptions", () => {
  it.each([
    [["payment_app"], { manualMode: "payment_app", achEnabled: false }],
    [["trust"], { manualMode: "trust", achEnabled: false }],
    [["ach"], { manualMode: "none", achEnabled: true }],
    [["payment_app", "ach"], { manualMode: "payment_app", achEnabled: true }],
    [["trust", "ach"], { manualMode: "trust", achEnabled: true }],
    // Order doesn't matter.
    [["ach", "payment_app"], { manualMode: "payment_app", achEnabled: true }],
    [["ach", "trust"], { manualMode: "trust", achEnabled: true }],
  ] as const)("accepts %j with Stripe on", (selected, settings) => {
    expect(parseSettlementOptions([...selected], ON)).toEqual({ ok: true, value: settings });
  });

  it("refuses nothing selected", () => {
    expect(parseSettlementOptions([], ON)).toEqual({ ok: false, reason: "Pick at least one way to settle up" });
    expect(parseSettlementOptions([], OFF)).toEqual({ ok: false, reason: "Pick at least one way to settle up" });
  });

  it("refuses Trust and Payment app together", () => {
    for (const selected of [["trust", "payment_app"], ["payment_app", "trust"]] as SettlementOption[][]) {
      expect(parseSettlementOptions(selected, ON)).toEqual({
        ok: false,
        reason: "Choose either Trust or Payment app, not both",
      });
    }
  });

  it("refuses all three", () => {
    const result = parseSettlementOptions(["payment_app", "trust", "ach"], ON);
    expect(result.ok).toBe(false);
  });

  it("refuses duplicates, even of a valid option", () => {
    expect(parseSettlementOptions(["trust", "trust"], ON).ok).toBe(false);
    expect(parseSettlementOptions(["ach", "ach"], ON).ok).toBe(false);
    expect(parseSettlementOptions(["payment_app", "ach", "ach"], ON).ok).toBe(false);
  });

  it("refuses an option it doesn't know", () => {
    expect(parseSettlementOptions(["paypal" as SettlementOption], ON).ok).toBe(false);
  });

  it("refuses ACH where Stripe isn't available, alone or paired", () => {
    for (const selected of [["ach"], ["payment_app", "ach"], ["trust", "ach"]] as SettlementOption[][]) {
      expect(parseSettlementOptions(selected, OFF)).toEqual({
        ok: false,
        reason: "Bank transfers aren't available",
      });
    }
  });

  it("allows the manual options without Stripe", () => {
    expect(parseSettlementOptions(["payment_app"], OFF).ok).toBe(true);
    expect(parseSettlementOptions(["trust"], OFF).ok).toBe(true);
  });

  // The full table: every subset, with Stripe on and off, against the rule
  // stated plainly. Guards the cases above from missing a combination.
  it.each(SUBSETS)("matches the rule for %j", (...selected) => {
    for (const opts of [ON, OFF]) {
      const manual = selected.filter((o) => o !== "ach");
      const expectedOk =
        selected.length >= 1 &&
        selected.length <= 2 &&
        manual.length <= 1 &&
        (opts.stripeAvailable || !selected.includes("ach"));
      expect(parseSettlementOptions(selected, opts).ok, `${JSON.stringify(selected)} stripe=${opts.stripeAvailable}`).toBe(
        expectedOk
      );
    }
  });
});

describe("effectiveOptions", () => {
  it("lists what a group offers, in a stable order", () => {
    expect(effectiveOptions({ manualMode: "payment_app", achEnabled: true }, ON)).toEqual(["payment_app", "ach"]);
    expect(effectiveOptions({ manualMode: "trust", achEnabled: true }, ON)).toEqual(["trust", "ach"]);
    expect(effectiveOptions({ manualMode: "none", achEnabled: true }, ON)).toEqual(["ach"]);
    expect(effectiveOptions({ manualMode: "trust", achEnabled: false }, ON)).toEqual(["trust"]);
  });

  it("drops ACH when Stripe is off, even if the group has it on", () => {
    expect(effectiveOptions({ manualMode: "payment_app", achEnabled: true }, OFF)).toEqual(["payment_app"]);
    expect(effectiveOptions({ manualMode: "trust", achEnabled: true }, OFF)).toEqual(["trust"]);
  });

  it("can leave an ACH-only group with nothing when Stripe is off", () => {
    // A dev database copied somewhere without Stripe. The API layer decides
    // what to tell people; the rule just doesn't pretend ACH is there.
    expect(effectiveOptions({ manualMode: "none", achEnabled: true }, OFF)).toEqual([]);
  });
});

describe("optionsFromSettings", () => {
  it("round-trips every valid selection", () => {
    for (const selected of SUBSETS) {
      const parsed = parseSettlementOptions(selected, ON);
      if (!parsed.ok) continue;
      expect(new Set(optionsFromSettings(parsed.value))).toEqual(new Set(selected));
    }
  });
});

describe("canUse", () => {
  const paymentAppAndAch = { manualMode: "payment_app", achEnabled: true } as const;

  it("allows exactly the group's options", () => {
    expect(canUse(paymentAppAndAch, "payment_app", ON)).toBe(true);
    expect(canUse(paymentAppAndAch, "ach", ON)).toBe(true);
    expect(canUse(paymentAppAndAch, "trust", ON)).toBe(false);
  });

  it("refuses ACH without Stripe", () => {
    expect(canUse(paymentAppAndAch, "ach", OFF)).toBe(false);
    expect(canUse(paymentAppAndAch, "payment_app", OFF)).toBe(true);
  });

  it("refuses Payment app in a Trust group and the reverse", () => {
    expect(canUse({ manualMode: "trust", achEnabled: false }, "payment_app", ON)).toBe(false);
    expect(canUse({ manualMode: "payment_app", achEnabled: false }, "trust", ON)).toBe(false);
  });
});
