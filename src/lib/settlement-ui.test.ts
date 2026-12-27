import { describe, expect, it } from "vitest";
import { describeSettlement, timeAgo, toggleOption } from "./settlement-ui";

describe("toggleOption", () => {
  const on = { stripeAvailable: true };

  it("turns an option on and off", () => {
    expect(toggleOption(["payment_app"], "ach", on)).toEqual({ selected: ["payment_app", "ach"], note: null });
    expect(toggleOption(["payment_app", "ach"], "ach", on)).toEqual({ selected: ["payment_app"], note: null });
  });

  it("swaps Trust and Payment app rather than refusing, and says why", () => {
    expect(toggleOption(["payment_app"], "trust", on)).toEqual({
      selected: ["trust"],
      note: "Trust and Payment app can't both be on: one has the payer confirm, the other the person paid. Switched to Trust.",
    });
    expect(toggleOption(["trust", "ach"], "payment_app", on)).toEqual({
      selected: ["payment_app", "ach"],
      note: "Trust and Payment app can't both be on: one has the payer confirm, the other the person paid. Switched to Payment app.",
    });
  });

  it("keeps the last option on and asks for at least one", () => {
    expect(toggleOption(["trust"], "trust", on)).toEqual({ selected: ["trust"], note: "Pick at least one." });
    expect(toggleOption(["ach"], "ach", on)).toEqual({ selected: ["ach"], note: "Pick at least one." });
  });

  it("ignores ACH where Stripe isn't available", () => {
    expect(toggleOption(["payment_app"], "ach", { stripeAvailable: false })).toEqual({
      selected: ["payment_app"],
      note: null,
    });
  });

  it("keeps a stable order whatever the click order", () => {
    expect(toggleOption(["ach"], "payment_app", on).selected).toEqual(["payment_app", "ach"]);
  });

  it("never produces a combination the server would refuse", async () => {
    const { parseSettlementOptions } = await import("./settlement-modes");
    const all = ["payment_app", "trust", "ach"] as const;
    let states: (typeof all)[number][][] = [["payment_app"]];
    const seen = new Set<string>();
    while (states.length) {
      const next: (typeof all)[number][][] = [];
      for (const s of states) {
        const key = s.join(",");
        if (seen.has(key)) continue;
        seen.add(key);
        expect(parseSettlementOptions(s, on).ok, key).toBe(true);
        for (const o of all) next.push(toggleOption(s, o, on).selected);
      }
      states = next;
    }
    expect(seen.size).toBe(5);
  });
});

describe("describeSettlement", () => {
  const nameOf = (id: string) => ({ a: "Alex", b: "Blair" })[id] ?? "Unknown";
  const base = { fromUser: "b", toUser: "a", paymentApp: null, stripePaymentMethodType: null, declineReason: null, resolvedBy: null };
  const d = (s: Record<string, unknown>, meId = "c") => describeSettlement({ ...base, ...s } as never, { nameOf, meId });

  it.each([
    [{ method: "payment_app", paymentApp: "venmo", status: "succeeded" }, "Venmo · Confirmed by Alex", "positive"],
    [{ method: "payment_app", paymentApp: "cashapp", status: "awaiting_confirmation" }, "Cash App · Waiting for Alex", "warning"],
    [{ method: "payment_app", paymentApp: "zelle", status: "declined", declineReason: "Wrong amount" }, "Zelle · Declined: Wrong amount", "muted"],
    [{ method: "payment_app", paymentApp: "venmo", status: "declined" }, "Venmo · Declined", "muted"],
    [{ method: "payment_app", paymentApp: "venmo", status: "canceled" }, "Venmo · Canceled by Blair", "muted"],
    [{ method: "cash", status: "succeeded" }, "Paid outside Squared", "positive"],
    [{ method: "received", status: "succeeded" }, "Paid outside Squared · Recorded by Alex", "positive"],
    [{ method: "stripe", stripePaymentMethodType: "us_bank_account", status: "processing" }, "Bank transfer · Processing", "warning"],
    [{ method: "stripe", stripePaymentMethodType: "us_bank_account", status: "succeeded" }, "Bank transfer · Paid", "positive"],
    [{ method: "stripe", stripePaymentMethodType: "us_bank_account", status: "reversed" }, "Bank transfer · Reversed", "muted"],
    [{ method: "stripe", stripePaymentMethodType: "us_bank_account", status: "failed" }, "Bank transfer · Failed", "muted"],
    [{ method: "stripe", stripePaymentMethodType: "card", status: "succeeded" }, "Card · Paid", "positive"],
    [{ method: "stripe", status: "pending" }, "Bank transfer · Waiting for payment", "warning"],
  ])("%j reads %s", (s, label, tone) => {
    expect(d(s)).toEqual({ label, tone });
  });

  it("says 'you' when you recorded a payment made to you", () => {
    expect(d({ method: "received", status: "succeeded" }, "a").label).toBe("Paid outside Squared · Recorded by you");
  });

  it("says you, not your name", () => {
    expect(d({ method: "payment_app", paymentApp: "venmo", status: "succeeded" }, "a").label).toBe("Venmo · Confirmed by you");
    expect(d({ method: "payment_app", paymentApp: "venmo", status: "awaiting_confirmation" }, "a").label).toBe("Venmo · Waiting for you");
    expect(d({ method: "payment_app", paymentApp: "venmo", status: "canceled" }, "b").label).toBe("Venmo · Canceled by you");
  });
});

describe("timeAgo", () => {
  const now = new Date("2026-12-12T12:00:00Z");
  it.each([
    ["2026-12-12T11:59:40Z", "just now"],
    ["2026-12-12T11:55:00Z", "5m ago"],
    ["2026-12-12T10:00:00Z", "2h ago"],
    ["2026-12-10T12:00:00Z", "2d ago"],
    ["2026-11-01T12:00:00Z", "Nov 1"],
    ["2026-12-12T12:05:00Z", "just now"],
  ])("%s is %s", (iso, text) => {
    expect(timeAgo(iso, now)).toBe(text);
  });
});
