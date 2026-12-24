// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExpenseForm } from "./expense-form";

afterEach(cleanup);

const members = [
  { id: "me", name: "Jay Patel" },
  { id: "priya", name: "Priya Shah" },
  { id: "sam", name: "Sam Lee", invited: true },
];

describe("ExpenseForm with someone invited", () => {
  it("leaves them out by default, and never offers them as the payer", () => {
    render(<ExpenseForm members={members} meId="me" submitLabel="Add expense" onSubmit={async () => {}} />);
    const payer = screen.getByRole("combobox", { name: "Paid by" });
    expect(within(payer).getAllByRole("option").map((o) => o.textContent)).toEqual(["You", "Priya Shah"]);
    const sam = screen.getByRole("button", { name: /Sam Lee/ });
    expect(sam).toHaveTextContent("invited");
    expect(sam).toHaveAttribute("aria-pressed", "false");
  });

  async function submitWith(pickSam: boolean) {
    const onSubmit = vi.fn<(payload: { split: unknown }) => Promise<void>>(async () => {});
    render(<ExpenseForm members={members} meId="me" submitLabel="Add expense" onSubmit={onSubmit} />);
    await userEvent.type(screen.getByLabelText(/Description/), "Dinner");
    await userEvent.type(screen.getByLabelText(/Amount/), "30");
    if (pickSam) await userEvent.click(screen.getByRole("button", { name: /Sam Lee/ }));
    await userEvent.click(screen.getByRole("button", { name: "Add expense" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    return (onSubmit.mock.calls[0][0].split as { participants: { userId: string }[] }).participants.map((p) => p.userId);
  }

  it("splits without them unless they're picked", async () => {
    expect(await submitWith(false)).toEqual(["me", "priya"]);
  });

  it("puts them in when picked", async () => {
    expect(await submitWith(true)).toEqual(["me", "priya", "sam"]);
  });
});
