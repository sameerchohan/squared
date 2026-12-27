import type { PaymentApp, SettlementStatus } from "@/db/schema";
import type { SettlementOption } from "./settlement-modes";

// Display rules for settling up, kept out of the components so they can be
// tested on their own: what the option picker does when an option is
// clicked, how a payment reads in history, and "2h ago".

const ORDER: SettlementOption[] = ["payment_app", "trust", "ach"];
const LABEL: Record<SettlementOption, string> = { payment_app: "Payment app", trust: "Trust", ach: "Bank transfer" };

/**
 * The picker's answer to a click. Never shows an error for something the
 * person can't do: picking Trust while Payment app is on swaps them, with a
 * one-line reason, and turning off the last option leaves it on.
 */
export function toggleOption(
  selected: SettlementOption[],
  option: SettlementOption,
  { stripeAvailable }: { stripeAvailable: boolean }
): { selected: SettlementOption[]; note: string | null } {
  if (option === "ach" && !stripeAvailable) return { selected, note: null };
  const has = selected.includes(option);
  let next: SettlementOption[];
  let note: string | null = null;

  if (has) {
    if (selected.length === 1) return { selected, note: "Pick at least one." };
    next = selected.filter((o) => o !== option);
  } else {
    const other = option === "trust" ? "payment_app" : option === "payment_app" ? "trust" : null;
    next = [...selected, option];
    if (other && selected.includes(other)) {
      next = next.filter((o) => o !== other);
      note = `Trust and Payment app can't both be on: one has the payer confirm, the other the person paid. Switched to ${LABEL[option]}.`;
    }
  }
  return { selected: ORDER.filter((o) => next.includes(o)), note };
}

export const APP_LABEL: Record<PaymentApp, string> = { venmo: "Venmo", cashapp: "Cash App", zelle: "Zelle" };

type HistoryRow = {
  fromUser: string;
  toUser: string;
  method: string;
  status: SettlementStatus | string;
  paymentApp: string | null;
  stripePaymentMethodType: string | null;
  declineReason: string | null;
};

const STRIPE_STATUS: Record<string, [string, Tone]> = {
  pending: ["Waiting for payment", "warning"],
  processing: ["Processing", "warning"],
  succeeded: ["Paid", "positive"],
  failed: ["Failed", "muted"],
  reversed: ["Reversed", "muted"],
};

export type Tone = "positive" | "warning" | "muted";

/** How one payment reads in the group's history. */
export function describeSettlement(
  s: HistoryRow,
  { nameOf, meId }: { nameOf: (id: string) => string; meId: string }
): { label: string; tone: Tone } {
  const who = (id: string) => (id === meId ? "you" : nameOf(id));

  if (s.method === "cash") return { label: "Paid outside Squared", tone: "positive" };
  if (s.method === "received") return { label: `Paid outside Squared · Recorded by ${who(s.toUser)}`, tone: "positive" };

  if (s.method === "payment_app") {
    const app = APP_LABEL[s.paymentApp as PaymentApp] ?? "Payment app";
    switch (s.status) {
      case "succeeded":
        return { label: `${app} · Confirmed by ${who(s.toUser)}`, tone: "positive" };
      case "awaiting_confirmation":
        return { label: `${app} · Waiting for ${who(s.toUser)}`, tone: "warning" };
      case "declined":
        return { label: `${app} · Declined${s.declineReason ? `: ${s.declineReason}` : ""}`, tone: "muted" };
      case "canceled":
        return { label: `${app} · Canceled by ${who(s.fromUser)}`, tone: "muted" };
    }
  }

  const kind = s.stripePaymentMethodType === "card" ? "Card" : "Bank transfer";
  const [status, tone] = STRIPE_STATUS[s.status] ?? [s.status, "muted"];
  return { label: `${kind} · ${status}`, tone };
}

/** "just now", "5m ago", "2h ago", "2d ago", then the date. */
export function timeAgo(iso: string, now: Date = new Date()): string {
  const seconds = Math.max(0, Math.round((now.getTime() - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}
