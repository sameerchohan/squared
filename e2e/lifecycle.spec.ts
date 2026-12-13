import { expect, test, type Page } from "@playwright/test";
import { api, expectFullyVisible, expectNoSideways, groupWithDebt, person, scrollDown } from "./helpers";

async function clickInPlace(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name }).first().evaluate((el: HTMLElement) => el.click());
}

test("archive, read-only, restore, then delete", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair], { options: ["trust"], name: "Cabin weekend" });
  const page = alex.page;

  // While Blair owes, it can't be closed, and the dialog says why.
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  await clickInPlace(page, "Archive or delete");
  let dialog = page.getByRole("dialog", { name: "Archive or delete Cabin weekend?" });
  await expectFullyVisible(page, dialog);
  await expect(dialog.getByRole("alert")).toContainText("Not everyone is settled up yet.");
  await expect(dialog.getByRole("button", { name: "Move to archive" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Confirm delete" })).toBeDisabled();
  await page.keyboard.press("Escape");

  // Blair settles up; now it can be archived.
  await api(blair, `/api/groups/${group.id}/settlements`, { toUser: alex.id, amountCents: 2060, method: "cash" });
  await page.reload();
  await scrollDown(page);
  await clickInPlace(page, "Archive or delete");
  dialog = page.getByRole("dialog", { name: "Archive or delete Cabin weekend?" });
  await expectFullyVisible(page, dialog);
  await dialog.getByRole("button", { name: "Move to archive" }).click();
  await expect(dialog).toBeHidden();

  // Read-only: no adding, the banner says so, and Blair sees the same.
  await expect(page.getByRole("region", { name: "Archived group" })).toContainText("This group is read-only");
  await expect(page.getByText("Add an expense")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Settle-up options" })).toHaveCount(0);
  await blair.page.goto(`/groups/${group.id}`);
  await expect(blair.page.getByRole("region", { name: "Archived group" })).toBeVisible();
  await expect(blair.page.getByRole("button", { name: "Restore group" })).toHaveCount(0);
  await expectNoSideways(blair.page);

  // It's under Archived on the dashboard, separate from active groups.
  await page.goto("/");
  const tabs = page.getByRole("tablist", { name: "Which groups" });
  await expect(tabs.getByRole("tab", { name: "Archived (1)" })).toBeVisible();
  await expect(page.getByRole("link", { name: /Cabin weekend/ })).toHaveCount(0);
  await tabs.getByRole("tab", { name: "Active (0)" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.getByRole("tab", { name: "Archived (1)" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("link", { name: /Cabin weekend/ }).click();

  // Restore, then delete.
  await page.getByRole("button", { name: "Restore group" }).click();
  await expect(page.getByRole("region", { name: "Archived group" })).toHaveCount(0);
  await expect(page.getByText("Add an expense")).toBeVisible();
  await clickInPlace(page, "Archive or delete");
  dialog = page.getByRole("dialog", { name: "Archive or delete Cabin weekend?" });
  await dialog.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page).toHaveURL(/\/\?deleted=Cabin/);
  await expect(page.getByRole("status")).toContainText("Deleted Cabin weekend.");
  await expect(page.getByRole("link", { name: /Cabin weekend/ })).toHaveCount(0);

  // Gone for Blair too.
  await blair.page.goto(`/groups/${group.id}`);
  await expect(blair.page.getByText("This group isn't available")).toBeVisible();
});

test("only the creator sees the archive and delete controls", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair], { options: ["trust"] });
  await blair.page.goto(`/groups/${group.id}`);
  await expect(blair.page.getByText("Pay Alex")).toBeVisible();
  await expect(blair.page.getByRole("button", { name: "Archive or delete" })).toHaveCount(0);
});
