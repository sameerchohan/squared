// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PendingConfirmations, SettleUpCard, type SettleMember } from "./settle-up";

window.scrollTo = () => {};

const ME = "me";
const ALEX = "alex";
const nameOf = (id: string) => ({ me: "You", alex: "Alex", blair: "Blair" })[id] ?? "Unknown";

function member(id: string, apps: Partial<SettleMember["availableApps"]> = {}, status = "not_started"): SettleMember {
  return {
    id,
    name: nameOf(id),
    stripeOnboardingStatus: status,
    availableApps: { venmo: false, cashapp: false, zelle: false, venmoRequests: false, preferred: null, ...apps },
  };
}

// The API, faked at fetch: each test says what each path answers.
let routes: Record<string, (body: unknown) => unknown>;
const calls: { path: string; body: unknown }[] = [];
beforeEach(() => {
  routes = {};
  calls.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ path, body });
      const key = Object.keys(routes).find((k) => path.startsWith(k));
      if (!key) return new Response(JSON.stringify({ error: `no route for ${path}` }), { status: 500 });
      return new Response(JSON.stringify(routes[key](body)), { status: 200 });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCard(members: SettleMember[], options = ["payment_app"] as ("payment_app" | "trust" | "ach")[], amountCents = 6000) {
  return render(
    <SettleUpCard
      groupId="g1"
      options={options}
      suggestedTransfers={[{ fromUser: ME, toUser: ALEX, amountCents }]}
      members={members}
      settlements={[]}
      meId={ME}
      nameOf={nameOf}
      onChanged={() => {}}
    />
  );
}

describe("paying someone with no way to get paid", () => {
  it("says so, and the button can't be pressed", () => {
    renderCard([member(ME), member(ALEX)]);
    expect(screen.getByText("Alex hasn't added a way to get paid yet.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Pay with an app" })).toBeDisabled();
  });
});

describe("the pay dialog", () => {
  it.each([
    [{ venmo: true, cashapp: true, zelle: true }, ["Pay with Venmo", "Pay with Cash App", "Pay with Zelle"]],
    [{ cashapp: true }, ["Pay with Cash App"]],
    [{ zelle: true }, ["Pay with Zelle"]],
  ] as [Partial<Record<"venmo" | "cashapp" | "zelle", boolean>>, string[]][])("offers what the recipient has: %j", async (apps, buttons) => {
    const options = [
      apps.venmo && { app: "venmo", kind: "link", url: "https://venmo.com/alex?txn=pay&amount=60.00", bestEffort: false, mobileOnly: false },
      apps.cashapp && { app: "cashapp", kind: "link", url: "https://cash.app/$alex/60.00", noteSupported: false },
      apps.zelle && { app: "zelle", kind: "copy", contact: "alex@example.com", amountText: "60.00" },
    ].filter(Boolean);
    routes["/api/groups/g1/pay-options"] = () => ({ options });
    renderCard([member(ME), member(ALEX, apps)]);
    await userEvent.click(screen.getByRole("button", { name: "Pay with an app" }));
    const dialog = await screen.findByRole("dialog", { name: "Pay Alex" });
    for (const name of buttons) expect(await within(dialog).findByRole("button", { name: new RegExp(name) })).toBeInTheDocument();
    expect(within(dialog).getAllByRole("button", { name: /Pay with/ })).toHaveLength(buttons.length);
  });

  it("hides Venmo's phone-only link on a desktop, and says to try a phone", async () => {
    routes["/api/groups/g1/pay-options"] = () => ({
      options: [{ app: "venmo", kind: "link", url: "venmo://paycharge?txn=pay", bestEffort: true, mobileOnly: true }],
    });
    renderCard([member(ME), member(ALEX, { venmo: true })]);
    await userEvent.click(screen.getByRole("button", { name: "Pay with an app" }));
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/that works on this device. Try from your phone./)).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: /Pay with Venmo/ })).not.toBeInTheDocument();
  });

  it("won't pay more than is owed", async () => {
    routes["/api/groups/g1/pay-options"] = () => ({
      options: [{ app: "cashapp", kind: "link", url: "https://cash.app/$alex/60.00", noteSupported: false }],
    });
    renderCard([member(ME), member(ALEX, { cashapp: true })]);
    await userEvent.click(screen.getByRole("button", { name: "Pay with an app" }));
    const dialog = await screen.findByRole("dialog");
    // As a person would: the options appear, then they edit the amount.
    await within(dialog).findByRole("button", { name: /Pay with Cash App/ });
    await waitFor(() => expect(dialog).toHaveFocus());
    const amount = within(dialog).getByLabelText("Amount");
    await userEvent.clear(amount);
    await userEvent.type(amount, "60.01");
    expect(amount).toHaveValue("60.01");
    expect(within(dialog).getByText("That's more than you owe ($60.00).")).toBeInTheDocument();
    expect(await within(dialog).findByRole("button", { name: /Pay with Cash App/ })).toBeDisabled();
  });

  it("Zelle: shows what to copy, then records it on I sent it", async () => {
    routes["/api/groups/g1/pay-options"] = () => ({
      options: [{ app: "zelle", kind: "copy", contact: "alex@example.com", amountText: "60.00" }],
    });
    routes["/api/groups/g1/settlements"] = () => ({ settlementId: "s1", handoff: null });
    renderCard([member(ME), member(ALEX, { zelle: true })]);
    await userEvent.click(screen.getByRole("button", { name: "Pay with an app" }));
    await userEvent.click(await screen.findByRole("button", { name: "Pay with Zelle" }));
    expect(screen.getByText("alex@example.com")).toBeInTheDocument();
    expect(calls.some((c) => c.path === "/api/groups/g1/settlements")).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "I sent it" }));
    await screen.findByRole("dialog", { name: "Payment sent" });
    expect(calls.find((c) => c.path === "/api/groups/g1/settlements")?.body).toEqual({
      toUser: ALEX,
      amountCents: 6000,
      method: "payment_app",
      paymentApp: "zelle",
    });
  });
});

describe("paying by bank (dev only)", () => {
  it("shows the fee on top before anyone clicks through", async () => {
    renderCard([member(ME), member(ALEX, {}, "active")], ["payment_app", "ach"]);
    await userEvent.click(screen.getByRole("button", { name: "Pay by bank" }));
    expect(await screen.findByTestId("ach-fee-line")).toHaveTextContent("$60.00 + $0.49 bank fee = $60.49");
    expect(screen.getByText("Test mode: no real money moves.")).toBeInTheDocument();
  });

  it("updates the fee for a partial payment", async () => {
    renderCard([member(ME), member(ALEX, {}, "active")], ["trust", "ach"]);
    await userEvent.click(screen.getByRole("button", { name: "Pay by bank" }));
    // The dialog takes focus a moment after opening; a person types after that.
    await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
    const amount = screen.getByLabelText("Amount");
    await userEvent.clear(amount);
    await userEvent.type(amount, "1");
    expect(screen.getByTestId("ach-fee-line")).toHaveTextContent("$1.00 + $0.01 bank fee = $1.01");
  });

  it("can't start until the recipient has finished Stripe setup", async () => {
    renderCard([member(ME), member(ALEX)], ["trust", "ach"]);
    await userEvent.click(screen.getByRole("button", { name: "Pay by bank" }));
    expect(await screen.findByText(/hasn't finished setting up bank transfers yet/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Continue to your bank" })).toBeDisabled();
  });
});

describe("confirming as the payee", () => {
  const claim = {
    id: "s1",
    fromUser: ALEX,
    toUser: ME,
    amountCents: 2500,
    method: "payment_app",
    status: "awaiting_confirmation",
    paymentApp: "venmo",
    createdAt: new Date().toISOString(),
  };

  function renderPending(onChanged = vi.fn()) {
    render(<PendingConfirmations groupId="g1" settlements={[claim]} meId={ME} nameOf={nameOf} onChanged={onChanged} />);
    return onChanged;
  }

  it("asks with the amount and app, and confirms with one tap", async () => {
    routes["/api/groups/g1/settlements/s1/resolve"] = () => ({});
    const onChanged = renderPending();
    expect(screen.getByText(/says they sent you/)).toHaveTextContent("Alex says they sent you $25.00 on Venmo");
    expect(screen.getByText("Only tap Got it once you see the money in Venmo.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Got it" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.at(-1)).toEqual({ path: "/api/groups/g1/settlements/s1/resolve", body: { action: "confirm" } });
  });

  it("declines with a chosen reason", async () => {
    routes["/api/groups/g1/settlements/s1/resolve"] = () => ({});
    const onChanged = renderPending();
    await userEvent.click(screen.getByRole("button", { name: "Didn't get it" }));
    const dialog = await screen.findByRole("dialog", { name: "Didn't get it?" });
    expect(dialog).toHaveTextContent("Alex will be told, and the $25.00 goes back to what they owe.");
    await userEvent.click(within(dialog).getByLabelText("Wrong amount"));
    await userEvent.click(within(dialog).getByRole("button", { name: "Didn't get it" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(calls.at(-1)?.body).toEqual({ action: "decline", reason: "Wrong amount" });
  });

  it("refuses a reason over 200 characters before sending it", async () => {
    renderPending();
    await userEvent.click(screen.getByRole("button", { name: "Didn't get it" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog).toHaveFocus());
    await userEvent.click(within(dialog).getByLabelText("Something else"));
    const field = within(dialog).getByLabelText("What happened?");
    await userEvent.click(field);
    await userEvent.paste("x".repeat(201));
    await userEvent.click(within(dialog).getByRole("button", { name: "Didn't get it" }));
    expect(within(dialog).getByText("Keep the reason to 200 characters.")).toBeInTheDocument();
    expect(calls).toEqual([]);
  });

  it("shows nothing when nothing is waiting for you", () => {
    const { container } = render(
      <PendingConfirmations groupId="g1" settlements={[{ ...claim, toUser: "blair" }]} meId={ME} nameOf={nameOf} onChanged={() => {}} />
    );
    expect(container).toBeEmptyDOMElement();
  });
});
