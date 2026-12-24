// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvitesCard, settleLine } from "./invites-card";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const invite = (id: string, groupName: string) => ({
  id,
  groupName,
  emoji: null,
  inviter: "Jay P.",
  memberCount: 5,
  someNames: ["Jay", "Priya", "Sam"],
  settlementOptions: ["payment_app" as const],
  createdAt: new Date().toISOString(),
});

const calls: { path: string; method?: string }[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  calls.length = 0;
  push.mockReset();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push({ path, method: init?.method });
      return new Response(JSON.stringify(path.endsWith("/accept") ? { groupId: "g9" } : { ok: true }), { status: 200 });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const declines = () => calls.filter((c) => c.path.endsWith("/decline"));

describe("InvitesCard", () => {
  it("shows nothing when there are no invites", () => {
    const { container } = render(<InvitesCard invites={[]} onChanged={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says who invited you, who's in it, and how it settles", () => {
    render(<InvitesCard invites={[invite("i1", "Cabo")]} onChanged={() => {}} />);
    expect(screen.getByText("1 invite")).toBeInTheDocument();
    expect(screen.getByText(/Jay P\. invited you · Jay, Priya, Sam \+2/)).toBeInTheDocument();
    expect(screen.getByText("Settles up by payment apps")).toBeInTheDocument();
  });

  it("joins and goes to the group", async () => {
    render(<InvitesCard invites={[invite("i1", "Cabo")]} onChanged={() => {}} />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Join group" })));
    expect(calls).toEqual([{ path: "/api/invitations/i1/accept", method: "POST" }]);
    expect(push).toHaveBeenCalledWith("/groups/g9?joined=1");
  });

  it("hides a decline at once and sends it only after five seconds", async () => {
    const onChanged = vi.fn();
    render(<InvitesCard invites={[invite("i1", "Cabo"), invite("i2", "Ski")]} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline the invite to Cabo" }));
    expect(screen.queryByRole("button", { name: "Decline the invite to Cabo" })).not.toBeInTheDocument();
    expect(screen.getByText("Declined Cabo.")).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTime(4900));
    expect(declines()).toHaveLength(0);
    await act(async () => vi.advanceTimersByTime(200));
    expect(declines()).toEqual([{ path: "/api/invitations/i1/decline", method: "POST" }]);
    expect(onChanged).toHaveBeenCalled();
  });

  it("a decline already sent isn't sent again when the page is left", async () => {
    const { unmount } = render(<InvitesCard invites={[invite("i1", "Cabo")]} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline the invite to Cabo" }));
    await act(async () => vi.advanceTimersByTime(5100));
    unmount();
    expect(declines()).toHaveLength(1);
  });

  it("undo within five seconds sends nothing, ever", async () => {
    const { unmount } = render(<InvitesCard invites={[invite("i1", "Cabo")]} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline the invite to Cabo" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByRole("button", { name: "Join group" })).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTime(10_000));
    unmount();
    expect(declines()).toHaveLength(0);
  });

  it("a second decline sends the first straight away, and each only once", async () => {
    render(<InvitesCard invites={[invite("i1", "Cabo"), invite("i2", "Ski")]} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline the invite to Cabo" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Decline the invite to Ski" })));
    expect(declines().map((c) => c.path)).toEqual(["/api/invitations/i1/decline"]);
    await act(async () => vi.advanceTimersByTime(6000));
    expect(declines().map((c) => c.path)).toEqual(["/api/invitations/i1/decline", "/api/invitations/i2/decline"]);
  });

  it("leaving the page during the undo window still sends the decline", () => {
    const { unmount } = render(<InvitesCard invites={[invite("i1", "Cabo")]} onChanged={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Decline the invite to Cabo" }));
    unmount();
    expect(declines()).toEqual([{ path: "/api/invitations/i1/decline", method: "POST" }]);
  });
});

describe("settleLine", () => {
  it("lists the group's ways to settle", () => {
    expect(settleLine([])).toBe("Expenses only, no settling up in the app");
    expect(settleLine(["trust"])).toBe("Settles up by cash or anything");
    expect(settleLine(["payment_app", "ach"])).toBe("Settles up by payment apps or bank transfer");
  });
});
