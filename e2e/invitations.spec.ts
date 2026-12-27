import { expect, test, type Page } from "@playwright/test";
import { api, expectFullyVisible, expectNoSideways, groupWithDebt, joinViaLink, person, scrollDown } from "./helpers";

/** Opens the Members card if it's folded, from wherever the page is scrolled. */
async function openMembers(page: Page) {
  const toggle = page.getByRole("button", { name: /^Members/ });
  if ((await toggle.getAttribute("aria-expanded")) === "false") await toggle.evaluate((el: HTMLElement) => el.click());
}

test("add a friend and a new address from the Members card; the friend joins from their dashboard", async ({ browser }) => {
  const alex = await person(browser, "Alex Rivera");
  const blair = await person(browser, "Blair");
  const dana = await person(browser, "Dana Kim");
  // Alex and Dana are friends from an earlier trip.
  const earlier = await groupWithDebt(alex, [], { name: "Ski week" });
  await joinViaLink(alex, earlier.id, [dana]);
  const group = await groupWithDebt(alex, [blair], { name: "Cabo 2027" });

  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  await openMembers(page);
  await page.getByRole("button", { name: "Add people" }).evaluate((el: HTMLElement) => el.click());
  const sheet = page.getByRole("dialog", { name: "Add people to Cabo 2027" });
  await expectFullyVisible(page, sheet.getByRole("button", { name: /^Send/ }));
  await expect(sheet.getByRole("region", { name: "Start from a past group" })).toContainText("Ski week");

  // Dana from the past group, by keyboard; a new person by typed address.
  await sheet.getByRole("checkbox", { name: /Dana Kim/ }).first().focus();
  await page.keyboard.press("Space");
  const search = sheet.getByRole("textbox", { name: "Search friends or enter an email" });
  await search.fill("new-friend@example.com");
  await search.press("Enter");
  await expect(sheet.getByRole("button", { name: "Remove new-friend@example.com" })).toBeVisible();
  await expectNoSideways(page);
  await sheet.getByRole("button", { name: "Send 2 invites" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Invites sent to 2 people")).toBeVisible();
  const invited = page.getByRole("region", { name: "Invited" });
  await expect(invited).toContainText("Dana Kim");
  await expect(invited).toContainText("new-friend@example.com");
  await expect(invited).toContainText("Invited · just now");
  // Long addresses must not squeeze the avatars into slivers (they once had no size at all).
  for (const box of await invited.locator("span.rounded-full[aria-hidden='true']").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()))) {
    expect(box.width).toBeGreaterThanOrEqual(30);
    expect(box.height).toBeGreaterThanOrEqual(30);
  }

  // Dana sees it on their dashboard and joins in one tap.
  await dana.page.goto("/");
  await expect(dana.page.getByText("Alex R. invited you")).toBeVisible();
  await expectNoSideways(dana.page);
  await dana.page.getByRole("button", { name: "Join group" }).click();
  await expect(dana.page).toHaveURL(new RegExp(`/groups/${group.id}`));
  await expect(dana.page.getByRole("status").filter({ hasText: "You've been added to Cabo 2027" })).toBeVisible();

  // Alex's Invited list no longer has Dana; the typed address can be canceled.
  await page.reload();
  await openMembers(page);
  await expect(invited).not.toContainText("Dana Kim");
  await invited.getByRole("button", { name: "Cancel the invite for new-friend@example.com" }).click();
  await expect(page.getByText("Canceled the invite for new-friend@example.com.")).toBeVisible();
  await expect(page.getByRole("region", { name: "Invited" })).toHaveCount(0);
});

test("with many friends, the list scrolls and Send stays on screen", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const friends = [];
  for (let i = 0; i < 10; i++) friends.push(await person(browser, `Friend ${String.fromCharCode(65 + i)}`));
  const earlier = await groupWithDebt(alex, [], { name: "Big trip" });
  await joinViaLink(alex, earlier.id, friends);
  const group = await groupWithDebt(alex, [], { name: "Next trip" });

  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  await openMembers(page);
  await page.getByRole("button", { name: "Add people" }).evaluate((el: HTMLElement) => el.click());
  const sheet = page.getByRole("dialog", { name: "Add people to Next trip" });
  await expect(sheet.getByRole("region", { name: "All friends" })).toContainText("Friend J");
  await expectFullyVisible(page, sheet.getByRole("button", { name: /^Send/ }));
  await expectFullyVisible(page, sheet.getByRole("textbox", { name: "Search friends or enter an email" }));

  // The last friend is reachable by keyboard and scrolls into view inside the sheet.
  const last = sheet.getByRole("region", { name: "All friends" }).getByRole("checkbox", { name: /Friend J/ });
  await last.focus();
  await page.keyboard.press("Space");
  await expect(sheet.getByRole("button", { name: "Send invite" })).toBeEnabled();
  await expectFullyVisible(page, last);
  await expectFullyVisible(page, sheet.getByRole("button", { name: "Send invite" }));
  await expectNoSideways(page);
});

test("a new group offers to add people straight away, or share its link", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const page = alex.page;
  await page.goto("/");
  await page.getByLabel("Group name").fill("Lake house");
  await page.getByRole("button", { name: "Create group" }).click();
  const sheet = page.getByRole("dialog", { name: "Add people to Lake house" });
  await expectFullyVisible(page, sheet);
  await expect(sheet.getByText(/Once you've split with people/)).toBeVisible();
  await sheet.getByRole("button", { name: "Or share the group's invite link" }).click();
  const linkDialog = page.getByRole("dialog", { name: "Invite people to Lake house" });
  await expect(linkDialog.getByRole("textbox", { name: "Invite link" })).toHaveValue(/\/join\//);
  await page.keyboard.press("Escape");
  await expect(linkDialog).toBeHidden();

  await page.getByLabel("Group name").fill("Book club");
  await page.getByRole("button", { name: "Create group" }).click();
  await page.getByRole("dialog", { name: "Add people to Book club" }).getByRole("button", { name: "Skip for now" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /Book club/ })).toBeVisible();
});

test("a friend who declines is covered by the payer, and the expense says so", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const sam = await person(browser, "Sam Lee");
  const earlier = await groupWithDebt(alex, [], { name: "Earlier" });
  await joinViaLink(alex, earlier.id, [sam]);
  const { group } = await api(alex, "/api/groups", { name: "Dinner club" });
  await api(alex, `/api/groups/${group.id}/invitations`, { userIds: [sam.id] });
  await api(alex, `/api/groups/${group.id}/expenses`, {
    description: "Tasting menu",
    amountCents: 6000,
    split: { type: "equal", participants: [{ userId: alex.id }, { userId: sam.id }] },
  });

  // Sam declines, changes their mind, then declines for real.
  await sam.page.goto("/");
  await sam.page.getByRole("button", { name: "Decline the invite to Dinner club" }).click();
  await expect(sam.page.getByText("Declined Dinner club.")).toBeVisible();
  await sam.page.getByRole("button", { name: "Undo" }).click();
  await expect(sam.page.getByRole("button", { name: "Join group" })).toBeVisible();
  await sam.page.getByRole("button", { name: "Decline the invite to Dinner club" }).click();
  await expect(sam.page.getByText("Declined Dinner club.")).toBeHidden({ timeout: 8000 });
  await sam.page.reload();
  await expect(sam.page.getByRole("button", { name: "Join group" })).toHaveCount(0);

  await alex.page.goto(`/groups/${group.id}`);
  await expect(alex.page.getByText("Sam Lee didn't join, so you're covering their part for now. Edit to re-split.")).toBeVisible();
  await openMembers(alex.page);
  const invited = alex.page.getByRole("region", { name: "Invited" });
  await expect(invited).toContainText("Didn't join");
  await expect(invited.getByRole("button", { name: "Invite Sam Lee again" })).toBeVisible();
  await expectNoSideways(alex.page);
});
