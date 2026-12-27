// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FriendsView, togetherLine, type FriendsData } from "./friends-view";

const push = vi.fn();
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, refresh }) }));

const features = { appEnv: "prod", stripePayments: false } as unknown as Parameters<typeof FriendsView>[0]["features"];
const me = { name: "Jay Patel", email: "jay@example.com" };
const ago = new Date(Date.now() - 3 * 3600_000).toISOString();

function data(over: Partial<FriendsData> = {}): FriendsData {
  return {
    friends: [
      { id: "priya", name: "Priya Shah", email: "priya@example.com", hidden: false, groupsTogether: 2 },
      { id: "sam", name: "Sam Lee", email: "sam@example.com", hidden: true, groupsTogether: 0 },
    ],
    blocked: [],
    received: { friendRequests: [], groupInvites: [] },
    sent: { friendRequests: [], groupInvites: [] },
    ...over,
  };
}

const calls: { path: string; method: string; body?: unknown; keepalive?: boolean }[] = [];
let server: FriendsData;
beforeEach(() => {
  calls.length = 0;
  server = data();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      calls.push({ path, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined, keepalive: init?.keepalive });
      if (path === "/api/friends") return new Response(JSON.stringify({ friends: server.friends, blocked: server.blocked }), { status: 200 });
      if (path === "/api/friends/pending") return new Response(JSON.stringify({ received: server.received, sent: server.sent }), { status: 200 });
      return new Response(JSON.stringify({ ok: true }), { status: path === "/api/friends/requests" ? 202 : 200 });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const writes = () => calls.filter((c) => c.method !== "GET");

describe("FriendsView: friends", () => {
  it("lists friends with how many groups they share, and marks hidden ones", () => {
    render(<FriendsView me={me} features={features} initial={data()} />);
    expect(screen.getByRole("tab", { name: "Friends (2)" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("In 2 groups together")).toBeInTheDocument();
    expect(screen.getByText("No groups together right now")).toBeInTheDocument();
    expect(screen.getByText("Hidden from suggestions")).toBeInTheDocument();
  });

  it("opens a friend's menu, and starts a group with them", () => {
    render(<FriendsView me={me} features={features} initial={data()} />);
    const toggle = screen.getByRole("button", { name: "Options for Priya Shah" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const menu = screen.getByRole("menu", { name: "Options for Priya Shah" });
    expect(within(menu).getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Start a group with Priya",
      "Hide from suggestions",
      "Remove friend",
      "Block",
    ]);
    expect(within(menu).getByRole("menuitem", { name: "Start a group with Priya" })).toHaveAttribute("href", "/?with=priya");
  });

  it("hides and unhides from suggestions", async () => {
    render(<FriendsView me={me} features={features} initial={data()} />);
    fireEvent.click(screen.getByRole("button", { name: "Options for Sam Lee" }));
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Show in suggestions" })));
    expect(writes()).toEqual([{ path: "/api/friends/sam", method: "PATCH", body: { hiddenFromSuggestions: false }, keepalive: undefined }]);
    expect(await screen.findByText("Sam Lee shows in suggestions again.")).toBeInTheDocument();
  });

  it("removes after confirming, with five seconds to undo before anything is sent", async () => {
    vi.useFakeTimers();
    render(<FriendsView me={me} features={features} initial={data()} />);
    fireEvent.click(screen.getByRole("button", { name: "Options for Priya Shah" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove friend" }));
    const dialog = screen.getByRole("dialog", { name: "Remove Priya Shah from your friends?" });
    expect(dialog).toHaveTextContent("You'll stay in your shared groups. Priya won't be notified.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(screen.queryByText("priya@example.com")).not.toBeInTheDocument();
    expect(screen.getByText("Removed Priya Shah.")).toBeInTheDocument();
    // Undo: back, and nothing sent, even after the five seconds.
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("priya@example.com")).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTime(6000));
    expect(writes()).toEqual([]);
    // Again, and let it go through.
    fireEvent.click(screen.getByRole("button", { name: "Options for Priya Shah" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove friend" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    await act(async () => vi.advanceTimersByTime(4900));
    expect(writes()).toEqual([]);
    server = data({ friends: [server.friends[1]] });
    await act(async () => vi.advanceTimersByTime(200));
    expect(writes()).toEqual([expect.objectContaining({ path: "/api/friends/priya", method: "DELETE" })]);
  });

  it("sends a waiting remove if the page goes away, so leaving never undoes it", () => {
    vi.useFakeTimers();
    const { unmount } = render(<FriendsView me={me} features={features} initial={data()} />);
    fireEvent.click(screen.getByRole("button", { name: "Options for Priya Shah" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove friend" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Remove" }));
    unmount();
    expect(writes()).toEqual([{ path: "/api/friends/priya", method: "DELETE", body: undefined, keepalive: true }]);
  });

  it("blocks after saying what it means", async () => {
    render(<FriendsView me={me} features={features} initial={data()} />);
    fireEvent.click(screen.getByRole("button", { name: "Options for Priya Shah" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Block" }));
    const dialog = screen.getByRole("dialog", { name: "Block Priya Shah?" });
    expect(dialog).toHaveTextContent("won't be told");
    expect(dialog).toHaveTextContent("Groups you already share stay as they are");
    server = data({ friends: [server.friends[1]], blocked: [{ id: "priya", name: "Priya Shah" }] });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Block" })));
    expect(writes()).toEqual([expect.objectContaining({ path: "/api/blocks", method: "POST", body: { userId: "priya" } })]);
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(screen.getByText("Blocked (1)")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Unblock Priya Shah" })).toBeInTheDocument();
  });

  it("says what to do with no friends yet", () => {
    render(<FriendsView me={me} features={features} initial={data({ friends: [] })} />);
    expect(screen.getByText("No friends yet")).toBeInTheDocument();
  });
});

describe("FriendsView: add a friend", () => {
  async function openDialog() {
    render(<FriendsView me={me} features={features} initial={data()} />);
    fireEvent.click(screen.getByRole("button", { name: "Add friend" }));
    const dialog = screen.getByRole("dialog", { name: "Add a friend" });
    await waitFor(() => expect(dialog).toHaveFocus());
    return dialog;
  }

  it("asks for a real address before sending anything", async () => {
    const dialog = await openDialog();
    fireEvent.change(within(dialog).getByLabelText(/Their email/), { target: { value: "not an email" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Send request" }));
    expect(await within(dialog).findByText(/Enter their email address/)).toBeInTheDocument();
    expect(writes()).toEqual([]);
  });

  it("sends and says the same thing whoever has the address", async () => {
    const dialog = await openDialog();
    fireEvent.change(within(dialog).getByLabelText(/Their email/), { target: { value: " New@Example.com " } });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Send request" })));
    expect(writes()).toEqual([expect.objectContaining({ path: "/api/friends/requests", method: "POST", body: { email: "New@Example.com" } })]);
    expect(await screen.findByText("Request sent to new@example.com. If they're on Squared, they'll see it.")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});

describe("FriendsView: pending", () => {
  const pending = () =>
    data({
      received: {
        friendRequests: [{ id: "r1", userId: "kai", name: "Kai Tan", email: "kai@example.com", createdAt: ago }],
        groupInvites: [],
      },
      sent: {
        friendRequests: [{ id: "s1", email: "someone@example.com", createdAt: ago }],
        groupInvites: [{ id: "g1", groupId: "grp", groupName: "Cabo 2027", label: "Dana Kim", createdAt: ago }],
      },
    });

  it("counts what's waiting on the tab, and lists both directions", () => {
    render(<FriendsView me={me} features={features} initial={pending()} initialTab="pending" />);
    expect(screen.getByRole("tab", { name: "Pending (1)" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Wants to be friends · 3h ago")).toBeInTheDocument();
    expect(screen.getByText("Friend request · Sent 3h ago")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Cabo 2027" })).toHaveAttribute("href", "/groups/grp");
    // The header badge says it too, in words.
    expect(screen.getByRole("link", { name: "Friends, 1 waiting" })).toBeInTheDocument();
  });

  it("accepts a request", async () => {
    render(<FriendsView me={me} features={features} initial={pending()} initialTab="pending" />);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Accept Kai Tan's request" })));
    expect(writes()).toEqual([expect.objectContaining({ path: "/api/friends/requests/r1/accept", method: "POST" })]);
    expect(await screen.findByText("You and Kai Tan are friends now.")).toBeInTheDocument();
  });

  it("declines and cancels with undo", async () => {
    vi.useFakeTimers();
    render(<FriendsView me={me} features={features} initial={pending()} initialTab="pending" />);
    fireEvent.click(screen.getByRole("button", { name: "Decline Kai Tan's request" }));
    expect(screen.queryByText("Kai Tan")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Friends" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText("Kai Tan")).toBeInTheDocument();
    // A second action sends the first straight away rather than losing it.
    fireEvent.click(screen.getByRole("button", { name: "Cancel the friend request to someone@example.com" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel the invite for Dana Kim to Cabo 2027" }));
    await act(async () => {});
    expect(writes()).toEqual([expect.objectContaining({ path: "/api/friends/requests/s1", method: "DELETE" })]);
    await act(async () => vi.advanceTimersByTime(5000));
    expect(writes().map((w) => w.path)).toEqual(["/api/friends/requests/s1", "/api/invitations/g1"]);
  });

  it("says when nothing's waiting either way", () => {
    render(<FriendsView me={me} features={features} initial={data()} initialTab="pending" />);
    expect(screen.getByText("Nothing waiting")).toBeInTheDocument();
  });
});

describe("togetherLine", () => {
  it("reads naturally", () => {
    expect(togetherLine(0)).toBe("No groups together right now");
    expect(togetherLine(1)).toBe("In 1 group together");
    expect(togetherLine(3)).toBe("In 3 groups together");
  });
});
