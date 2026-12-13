// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { SettlementOption } from "@/lib/settlement-modes";
import { SettlementOptionsPicker } from "./settlement-options-picker";

afterEach(cleanup);

function Harness({ stripe = true, initial = ["payment_app"] as SettlementOption[] }) {
  const [value, setValue] = useState<SettlementOption[]>(initial);
  return (
    <>
      <SettlementOptionsPicker value={value} onChange={setValue} stripeAvailable={stripe} />
      <output data-testid="value">{value.join(",")}</output>
    </>
  );
}

const box = (name: RegExp) => screen.getByRole("checkbox", { name });

describe("SettlementOptionsPicker", () => {
  it("shows Payment app checked by default, with who confirms each", () => {
    render(<Harness />);
    expect(box(/Payment app/)).toBeChecked();
    expect(box(/Trust/)).not.toBeChecked();
    expect(screen.getByText("Person paid confirms")).toBeInTheDocument();
    expect(screen.getByText("Payer confirms")).toBeInTheDocument();
  });

  it("swaps Trust in for Payment app, with the reason, and no error", async () => {
    render(<Harness />);
    await userEvent.click(box(/Trust/));
    expect(screen.getByTestId("value")).toHaveTextContent("trust");
    expect(box(/Payment app/)).not.toBeChecked();
    expect(screen.getByText(/Switched to Trust\./)).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the last option on", async () => {
    render(<Harness />);
    await userEvent.click(box(/Payment app/));
    expect(box(/Payment app/)).toBeChecked();
    expect(screen.getByText("Pick at least one.")).toBeInTheDocument();
  });

  it("adds ACH alongside a manual option", async () => {
    render(<Harness />);
    await userEvent.click(box(/Bank transfer/));
    expect(screen.getByTestId("value")).toHaveTextContent("payment_app,ach");
  });

  it("doesn't offer ACH where Stripe is off", () => {
    render(<Harness stripe={false} />);
    expect(screen.queryByRole("checkbox", { name: /Bank transfer/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  });

  it("works from the keyboard", async () => {
    render(<Harness />);
    box(/Trust/).focus();
    await userEvent.keyboard(" ");
    expect(screen.getByTestId("value")).toHaveTextContent("trust");
  });
});
