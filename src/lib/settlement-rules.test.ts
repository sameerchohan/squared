import { describe, expect, it } from "vitest";
import { SETTLEMENT_STATUSES } from "@/db/schema";
import {
  COUNTING_SETTLEMENT_STATUSES,
  RELEASED_SETTLEMENT_STATUSES,
  canWebhookTransition,
  settlementCounts,
  transitionSettlement,
  validateSettlement,
  type ResolveAction,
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

describe("transitionSettlement", () => {
  const PAYER = "payer";
  const PAYEE = "payee";
  const awaiting = {
    status: "awaiting_confirmation" as const,
    method: "payment_app" as const,
    fromUser: PAYER,
    toUser: PAYEE,
  };
  const confirm: ResolveAction = { type: "confirm" };
  const decline: ResolveAction = { type: "decline" };
  const cancel: ResolveAction = { type: "cancel" };

  describe("the allowed moves", () => {
    it("lets the payee confirm", () => {
      expect(transitionSettlement(awaiting, PAYEE, confirm)).toEqual({
        ok: true,
        value: { status: "succeeded", declineReason: null },
      });
    });

    it("lets the payee decline, with no reason", () => {
      expect(transitionSettlement(awaiting, PAYEE, decline)).toEqual({
        ok: true,
        value: { status: "declined", declineReason: null },
      });
    });

    it("lets the payee decline with a reason, trimmed", () => {
      expect(transitionSettlement(awaiting, PAYEE, { type: "decline", reason: "  Not in my Venmo yet " })).toEqual({
        ok: true,
        value: { status: "declined", declineReason: "Not in my Venmo yet" },
      });
    });

    it("treats a blank reason as none", () => {
      const result = transitionSettlement(awaiting, PAYEE, { type: "decline", reason: " \n " });
      expect(result.ok && result.value.declineReason).toBeNull();
    });

    it("lets the payer cancel", () => {
      expect(transitionSettlement(awaiting, PAYER, cancel)).toEqual({
        ok: true,
        value: { status: "canceled", declineReason: null },
      });
    });
  });

  describe("the wrong person", () => {
    it("stops the payer confirming their own payment", () => {
      expect(transitionSettlement(awaiting, PAYER, confirm)).toMatchObject({ ok: false, code: "forbidden" });
    });

    it("stops the payer declining", () => {
      expect(transitionSettlement(awaiting, PAYER, decline)).toMatchObject({ ok: false, code: "forbidden" });
    });

    it("stops the payee canceling", () => {
      expect(transitionSettlement(awaiting, PAYEE, cancel)).toMatchObject({ ok: false, code: "forbidden" });
    });

    it.each([confirm, decline, cancel])("stops anyone else doing %j", (action) => {
      expect(transitionSettlement(awaiting, "bystander", action)).toMatchObject({ ok: false, code: "forbidden" });
    });
  });

  describe("the wrong starting point", () => {
    const others = SETTLEMENT_STATUSES.filter((s) => s !== "awaiting_confirmation");

    it.each(others)("refuses every action on a %s settlement, from either party", (status) => {
      for (const [actor, action] of [
        [PAYEE, confirm],
        [PAYEE, decline],
        [PAYER, cancel],
      ] as const) {
        expect(transitionSettlement({ ...awaiting, status }, actor, action), `${actor} ${action.type}`).toMatchObject({
          ok: false,
          code: "conflict",
        });
      }
    });

    it("says plainly that a confirmed payment is already settled", () => {
      const result = transitionSettlement({ ...awaiting, status: "succeeded" }, PAYEE, confirm);
      expect(result).toEqual({ ok: false, code: "conflict", reason: "This payment was already confirmed." });
    });

    it.each(["stripe", "cash"] as const)("refuses a %s settlement, which nobody confirms by hand", (method) => {
      expect(transitionSettlement({ ...awaiting, method }, PAYEE, confirm)).toMatchObject({ ok: false });
    });
  });

  describe("decline reasons", () => {
    it("accepts 200 characters, counting an emoji as one", () => {
      expect(transitionSettlement(awaiting, PAYEE, { type: "decline", reason: "💸".repeat(200) }).ok).toBe(true);
    });

    it("refuses 201", () => {
      expect(transitionSettlement(awaiting, PAYEE, { type: "decline", reason: "x".repeat(201) })).toMatchObject({
        ok: false,
        code: "invalid",
      });
    });

    it("ignores a reason on anything but a decline", () => {
      const result = transitionSettlement(awaiting, PAYEE, { type: "confirm", reason: "thanks" } as ResolveAction);
      expect(result.ok && result.value.declineReason).toBeNull();
    });
  });
});

describe("canWebhookTransition", () => {
  const allowed = new Set([
    "pending>processing",
    "pending>succeeded",
    "pending>failed",
    "processing>succeeded",
    "processing>failed",
    "succeeded>reversed",
  ]);

  // Every pair of statuses, so nothing outside the list can slip through.
  it.each(SETTLEMENT_STATUSES.flatMap((from) => SETTLEMENT_STATUSES.map((to) => [from, to] as const)))(
    "%s -> %s",
    (from, to) => {
      expect(canWebhookTransition(from, to)).toBe(allowed.has(`${from}>${to}`));
    }
  );

  it("never moves a final settlement backwards, whatever arrives late", () => {
    for (const to of ["pending", "processing"] as const) {
      for (const from of ["succeeded", "failed", "reversed"] as const) {
        expect(canWebhookTransition(from, to)).toBe(false);
      }
    }
  });

  it("treats a replayed event as nothing to do", () => {
    for (const status of SETTLEMENT_STATUSES) {
      expect(canWebhookTransition(status, status)).toBe(false);
    }
  });
});
