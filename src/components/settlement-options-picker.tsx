"use client";

import { useId, useState } from "react";
import type { SettlementOption } from "@/lib/settlement-modes";
import { toggleOption } from "@/lib/settlement-ui";
import { cx } from "./ui";
import { CheckIcon } from "./icons";

const CARDS: {
  option: SettlementOption;
  title: string;
  body: string;
  confirmer: string;
}[] = [
  {
    option: "payment_app",
    title: "Payment app",
    body: "Pay with Venmo, Cash App or Zelle. They confirm they got it.",
    confirmer: "Person paid confirms",
  },
  {
    option: "trust",
    title: "Trust",
    body: "Pay however you like and mark it paid yourself.",
    confirmer: "Payer confirms",
  },
  {
    option: "ach",
    title: "Bank transfer (ACH)",
    body: "Pay through Squared from your bank. Small fee (0.8%, max $5) paid by the payer. Test mode.",
    confirmer: "Stripe confirms",
  },
];

/**
 * How a group settles up, as cards that toggle. Real checkboxes underneath,
 * so the keyboard and screen readers get the native behaviour; the card is
 * just a larger label. Picking something that can't combine swaps it in with
 * a one-line reason rather than showing an error, and the last option can't
 * be turned off.
 */
export function SettlementOptionsPicker({
  value,
  onChange,
  stripeAvailable,
  legend = "How will this group settle up?",
}: {
  value: SettlementOption[];
  onChange: (next: SettlementOption[]) => void;
  stripeAvailable: boolean;
  legend?: string;
}) {
  const [note, setNote] = useState<string | null>(null);
  const noteId = useId();
  const cards = CARDS.filter((c) => c.option !== "ach" || stripeAvailable);

  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={note ? noteId : undefined}>
      <legend className="mb-2 text-[13px] font-medium text-[var(--text)]">{legend}</legend>
      {cards.map((card) => {
        const checked = value.includes(card.option);
        return (
          <label
            key={card.option}
            className={cx(
              "relative flex cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-3 transition-colors duration-150",
              "has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-[var(--brand)] has-[:focus-visible]:ring-offset-1",
              checked
                ? "border-[var(--brand)] bg-[var(--brand-subtle)]"
                : "border-[var(--border-strong)] bg-[var(--surface)] hover:bg-[var(--surface-subtle)]"
            )}
          >
            <input
              type="checkbox"
              className="peer sr-only"
              checked={checked}
              onChange={() => {
                const result = toggleOption(value, card.option, { stripeAvailable });
                setNote(result.note);
                if (result.selected !== value) onChange(result.selected);
              }}
            />
            <span
              aria-hidden="true"
              className={cx(
                "mt-0.5 grid h-[18px] w-[18px] shrink-0 place-items-center rounded-[5px] border",
                checked
                  ? "border-[var(--brand)] bg-[var(--brand)] text-[var(--on-brand)]"
                  : "border-[var(--border-strong)] bg-[var(--surface)]"
              )}
            >
              {checked && <CheckIcon className="h-3 w-3" />}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="text-[14px] font-medium text-[var(--text)]">{card.title}</span>
                <span className="rounded-full bg-[var(--surface-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                  {card.confirmer}
                </span>
              </span>
              <span className="mt-0.5 block text-[13px] leading-relaxed text-[var(--text-muted)]">{card.body}</span>
            </span>
          </label>
        );
      })}
      <p id={noteId} aria-live="polite" className="min-h-[1.25rem] text-[12px] leading-snug text-[var(--text-muted)]">
        {note}
      </p>
    </fieldset>
  );
}
