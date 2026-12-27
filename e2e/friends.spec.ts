import { expect, test } from "@playwright/test";
import { mintVerifyToken } from "../src/server/email-verification";
import { expectFullyVisible, expectNoSideways, groupWithDebt, joinViaLink, person, type Person } from "./helpers";

async function verify(p: Person) {
  const token = await mintVerifyToken({ id: p.id, email: p.email });
  await p.page.goto(`/verify-email?token=${encodeURIComponent(token)}`);
  await expect(p.page).toHaveURL(/result=verified/);
}

test("add a friend by email; they see a badge and accept from Pending", async ({ browser }) => {
  test.skip(!process.env.JWT_SECRET, "needs the server's JWT_SECRET to verify an address");
  const alex = await person(browser, "Alex Rivera");
  const blair = await person(browser, "Blair Cho");
  await verify(blair);

  const page = alex.page;
  await page.goto("/");
  await page.getByRole("link", { name: "Friends" }).click();
  await expect(page.getByRole("heading", { name: "Friends", level: 1 })).toBeVisible();
  await expectNoSideways(page);
  await page.getByRole("button", { name: "Add friend" }).click();
  const dialog = page.getByRole("dialog", { name: "Add a friend" });
  await expectFullyVisible(page, dialog.getByRole("button", { name: "Send request" }));
  await dialog.getByLabel(/Their email/).fill(blair.email.toUpperCase());
  await page.keyboard.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`Request sent to ${blair.email}. If they're on Squared, they'll see it.`)).toBeVisible();
  await page.getByRole("tab", { name: "Pending" }).click();
  await expect(page.getByText(blair.email, { exact: true })).toBeVisible();
  await expect(page.getByText(/Friend request · Sent just now/)).toBeVisible();

  // Blair's header says something's waiting, in words for a screen reader.
  await blair.page.goto("/");
  const badge = blair.page.getByRole("link", { name: "Friends, 1 waiting" });
  await expect(badge).toBeVisible();
  await expectNoSideways(blair.page);
  await badge.click();
  await blair.page.getByRole("tab", { name: "Pending (1)" }).click();
  await expect(blair.page.getByText("Wants to be friends · just now")).toBeVisible();
  await blair.page.getByRole("button", { name: "Accept Alex Rivera's request" }).click();
  await expect(blair.page.getByText("You and Alex Rivera are friends now.")).toBeVisible();
  await expect(blair.page.getByRole("link", { name: "Friends", exact: true })).toBeVisible();
  await blair.page.getByRole("tab", { name: "Friends (1)" }).click();
  await expect(blair.page.getByText("Alex Rivera", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("tab", { name: "Friends (1)" })).toBeVisible();
  await page.getByRole("tab", { name: "Friends (1)" }).click();
  await expect(page.getByText("No groups together right now")).toBeVisible();
});

test("start a group with a friend, hide, remove with undo, then block and unblock", async ({ browser }) => {
  const alex = await person(browser, "Alex Rivera");
  const dana = await person(browser, "Dana Kim");
  const sam = await person(browser, "Sam Lee");
  const trip = await groupWithDebt(alex, [], { name: "Ski week" });
  await joinViaLink(alex, trip.id, [dana, sam]);

  const page = alex.page;
  await page.goto("/friends");
  await expect(page.getByText("In 1 group together").first()).toBeVisible();

  // Start a group with Dana: the new group's sheet opens with Dana ticked.
  await page.getByRole("button", { name: "Options for Dana Kim" }).click();
  await page.getByRole("menuitem", { name: "Start a group with Dana" }).click();
  await expect(page.getByText("Starting a group with Dana Kim.")).toBeVisible();
  await expect(page.getByLabel("Group name")).toBeFocused();
  await page.keyboard.type("Lake house");
  await page.getByRole("button", { name: "Create group" }).click();
  const sheet = page.getByRole("dialog", { name: "Add people to Lake house" });
  await expect(sheet.getByRole("button", { name: "Send invite" })).toBeEnabled();
  await expect(sheet.getByRole("list", { name: "Selected" })).toContainText("Dana Kim");
  await sheet.getByRole("button", { name: "Send invite" }).click();
  await expect(page).toHaveURL(/\/groups\//);

  // Hide Sam, then remove Dana and take it back.
  await page.goto("/friends");
  await page.getByRole("button", { name: "Options for Sam Lee" }).click();
  await page.getByRole("menuitem", { name: "Hide from suggestions" }).click();
  await expect(page.getByText("Sam Lee won't be suggested. They're still your friend.")).toBeVisible();
  await expect(page.getByText("Hidden from suggestions", { exact: true })).toBeVisible();

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.getByRole("button", { name: "Options for Dana Kim" }).click();
  const danaMenu = page.getByRole("menu", { name: "Options for Dana Kim" });
  await expectFullyVisible(page, danaMenu);
  await danaMenu.getByRole("menuitem", { name: "Remove friend" }).click();
  const confirm = page.getByRole("dialog", { name: "Remove Dana Kim from your friends?" });
  await expectFullyVisible(page, confirm.getByRole("button", { name: "Remove" }));
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Removed Dana Kim.")).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Dana Kim", { exact: true })).toBeVisible();
  await page.waitForTimeout(5500);
  await page.reload();
  await expect(page.getByText("Dana Kim", { exact: true })).toBeVisible();

  // Block Dana by keyboard, then unblock.
  const options = page.getByRole("button", { name: "Options for Dana Kim" });
  await options.focus();
  await page.keyboard.press("Enter");
  // The menu opens on its first item; End jumps to the last, Block.
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Block" })).toBeFocused();
  await page.keyboard.press("Enter");
  const blockDialog = page.getByRole("dialog", { name: "Block Dana Kim?" });
  await expectFullyVisible(page, blockDialog.getByRole("button", { name: "Block" }));
  await blockDialog.getByRole("button", { name: "Block" }).click();
  await expect(blockDialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Blocked (1)" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Friends (1)" })).toBeVisible();
  await expectNoSideways(page);
  await page.getByRole("button", { name: "Unblock Dana Kim" }).click();
  await expect(page.getByText("Unblocked Dana Kim.")).toBeVisible();
  await expect(page.getByRole("heading", { name: /Blocked/ })).toHaveCount(0);
});

test("choose who can invite you; it's saved at once", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const page = alex.page;
  await page.goto("/account");
  const onlyFriends = page.getByRole("radio", { name: /Only friends/ });
  await expect(page.getByRole("radio", { name: /Anyone with my email/ })).toBeChecked();
  await onlyFriends.check();
  await expect(page.getByText("Saved. Only friends can invite you now.")).toBeVisible();
  await page.reload();
  await expect(page.getByRole("radio", { name: /Only friends/ })).toBeChecked();
  await expectNoSideways(page);
});
