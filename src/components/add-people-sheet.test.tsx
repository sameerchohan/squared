// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AddPeopleSheet, describeInviteResult } from "./add-people-sheet";

const person = (id: string, name: string, status: "member" | "invited" | null = null) => ({ id, name, email: `${id}@example.com`, hidden: false, status });
const PRIYA = person("priya", "Priya Shah");
const SAM = person("sam", "Sam Lee");
const KAI = person("kai", "Kai Tan", "member");
const ROE = person("roe", "Roe Park", "invited");

let suggestions: unknown;
const posts: { path: string; body: unknown }[] = [];
beforeEach(() => {
  suggestions = { pastGroups: [{ id: "g0", name: "Ski week", emoji: "⛷️", people: [PRIYA, SAM, KAI] }], recent: [SAM], all: [KAI, PRIYA, ROE, SAM] };
  posts.length = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (path: string, init?: RequestInit) => {
      if (path.startsWith("/api/friends/suggestions")) return new Response(JSON.stringify(suggestions), { status: 200 });
      const body = JSON.parse(String(init?.body));
      posts.push({ path, body });
      return new Response(JSON.stringify({ sent: body.userIds.length + body.emails.length, alreadyInGroup: 0, alreadyInvited: 0 }), { status: 201 });
    })
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSheet() {
  const onSent = vi.fn();
  const onClose = vi.fn();
  render(<AddPeopleSheet groupId="g1" groupName="Cabo" open onClose={onClose} onSent={onSent} dismissLabel="Skip for now" />);
  return { onSent, onClose };
}
/** Loaded, and the dialog has taken focus the way it does on opening, as a person would see before typing. */
async function ready() {
  await screen.findByRole("region", { name: "All friends" });
  await waitFor(() => expect(screen.getByRole("dialog")).toHaveFocus());
}
const search = () => screen.getByRole("textbox", { name: "Search friends or enter an email" });
const sendButton = () => screen.getByRole("button", { name: /^Send/ });

describe("AddPeopleSheet", () => {
  it("lists past groups, recent and all friends, with those already in or invited unpickable", async () => {
    renderSheet();
    expect(await screen.findByRole("region", { name: "Start from a past group" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Recent" })).toBeInTheDocument();
    const all = screen.getByRole("region", { name: "All friends" });
    expect(all).toHaveTextContent("In group");
    expect(all).toHaveTextContent("Invited");
    const boxes = screen.getAllByRole("checkbox", { name: /Kai Tan|Roe Park/ });
    boxes.forEach((b) => expect(b).toBeDisabled());
    expect(sendButton()).toBeDisabled();
  });

  it("sends the picked friends by id, and counts them on the button", async () => {
    const { onSent } = renderSheet();
    const all = await screen.findByRole("region", { name: "All friends" });
    await userEvent.click(all.querySelectorAll("input")[1]); // Priya
    await userEvent.click(all.querySelectorAll("input")[3]); // Sam
    expect(sendButton()).toHaveTextContent("Send 2 invites");
    expect(screen.getByText("2 people selected")).toBeInTheDocument();
    await userEvent.click(sendButton());
    await waitFor(() => expect(onSent).toHaveBeenCalledWith({ sent: 2, alreadyInGroup: 0, alreadyInvited: 0 }));
    expect(posts).toEqual([{ path: "/api/groups/g1/invitations", body: { userIds: ["priya", "sam"], emails: [] } }]);
  });

  it("adds a past group's people in one tap, skipping who's already in", async () => {
    renderSheet();
    await userEvent.click(await screen.findByRole("button", { name: "Add all" }));
    expect(screen.getByRole("button", { name: /All added/ })).toBeDisabled();
    expect(screen.getByRole("list", { name: "Selected" })).toHaveTextContent("Priya Shah");
    expect(screen.getByRole("list", { name: "Selected" })).toHaveTextContent("Sam Lee");
    expect(screen.getByRole("list", { name: "Selected" })).not.toHaveTextContent("Kai Tan");
    expect(sendButton()).toHaveTextContent("Send 2 invites");
  });

  it("invites a typed address with Enter, marked new, and sends it as an email", async () => {
    const { onSent } = renderSheet();
    await ready();
    await userEvent.type(search(), "New.Person@Example.com{Enter}");
    expect(search()).toHaveValue("");
    expect(screen.getByRole("button", { name: "Remove new.person@example.com" })).toHaveTextContent("new");
    await userEvent.click(sendButton());
    await waitFor(() => expect(onSent).toHaveBeenCalled());
    expect(posts[0].body).toEqual({ userIds: [], emails: ["new.person@example.com"] });
  });

  it("treats a friend's typed address as the friend", async () => {
    renderSheet();
    await ready();
    await userEvent.type(search(), "sam@example.com");
    expect(screen.queryByText(/by email/)).not.toBeInTheDocument();
    await userEvent.type(search(), "{Enter}");
    expect(screen.getByRole("button", { name: "Remove Sam Lee" })).toBeInTheDocument();
  });

  it("splits a pasted list of addresses into chips and says which it couldn't read", async () => {
    renderSheet();
    await ready();
    search().focus();
    await userEvent.paste("a@example.com, b@example.com; not-an-email");
    expect(screen.getByRole("button", { name: "Remove a@example.com" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove b@example.com" })).toBeInTheDocument();
    expect(screen.getByText("Couldn't read: not-an-email")).toBeInTheDocument();
    expect(sendButton()).toHaveTextContent("Send 2 invites");
  });

  it("removes the last chip with Backspace in an empty search", async () => {
    renderSheet();
    await ready();
    await userEvent.type(search(), "a@example.com{Enter}b@example.com{Enter}{Backspace}");
    expect(screen.queryByRole("button", { name: "Remove b@example.com" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove a@example.com" })).toBeInTheDocument();
  });

  it("searches by name, and says so when nothing matches", async () => {
    renderSheet();
    await ready();
    await userEvent.type(search(), "pri");
    expect(screen.getByRole("checkbox", { name: /Priya Shah/ })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: /Sam Lee/ })).not.toBeInTheDocument();
    await userEvent.clear(search());
    await userEvent.type(search(), "zzz");
    expect(screen.getByText(/No friends match/)).toBeInTheDocument();
  });

  it("explains what to do when there are no friends yet", async () => {
    suggestions = { pastGroups: [], recent: [], all: [] };
    renderSheet();
    expect(await screen.findByText(/Once you've split with people/)).toBeInTheDocument();
  });

  it("offers the dismiss label it was given", async () => {
    const { onClose } = renderSheet();
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    expect(onClose).toHaveBeenCalled();
  });
});

describe("describeInviteResult", () => {
  it("says what happened in plain words", () => {
    expect(describeInviteResult({ sent: 1, alreadyInGroup: 0, alreadyInvited: 0 })).toBe("Invite sent to 1 person");
    expect(describeInviteResult({ sent: 3, alreadyInGroup: 1, alreadyInvited: 2 })).toBe("Invites sent to 3 people · 1 already in group · 2 already invited");
    expect(describeInviteResult({ sent: 0, alreadyInGroup: 0, alreadyInvited: 0 })).toBe("Nobody new to invite.");
  });
});
