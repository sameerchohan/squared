import { expect, test } from "@playwright/test";
import { api, expectFullyVisible, expectNoSideways, joinViaLink, person, scrollDown } from "./helpers";

test("hand the group over, leave as owner by naming a successor, and the last one out archives it", async ({ browser }) => {
  const alex = await person(browser, "Alex Rivera");
  const blair = await person(browser, "Blair Cho");
  const casey = await person(browser, "Casey Diaz");
  const { group } = await api(alex, "/api/groups", { name: "Book club" });
  await joinViaLink(alex, group.id, [blair, casey]);

  // Alex hands it to Blair, by keyboard, from a scrolled page.
  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  const members = page.getByRole("button", { name: /^Members/ });
  if ((await members.getAttribute("aria-expanded")) === "false") await members.evaluate((el: HTMLElement) => el.click());
  // The "…" menu on Blair's row, by keyboard: open it, arrow to the item, Enter.
  const blairMenu = page.getByRole("button", { name: "Options for Blair Cho" });
  await blairMenu.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Options for Blair Cho" });
  await expectFullyVisible(page, menu);
  await expect(menu.getByRole("menuitem", { name: "Make owner" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: "Remove from group" })).toBeFocused();
  // Escape closes it and puts focus back on the button.
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(blairMenu).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  const handDialog = page.getByRole("dialog", { name: "Make Blair Cho the owner?" });
  await expectFullyVisible(page, handDialog.getByRole("button", { name: "Make owner" }));
  await expect(handDialog).toContainText("You'll be a regular member.");
  await handDialog.getByRole("button", { name: "Make owner" }).click();
  await expect(page.getByText("Blair Cho owns Book club now.")).toBeVisible();
  // No longer the owner: Alex's menu on others' rows is gone, and theirs only offers leaving.
  await expect(page.getByRole("button", { name: /^Options for (Blair|Casey)/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Options for you" }).click();
  await expect(page.getByRole("menu").getByRole("menuitem")).toHaveText(["Leave group"]);
  await page.keyboard.press("Escape");
  await expectNoSideways(page);

  // Blair, now the owner, has to name a successor to leave.
  const b = blair.page;
  await b.goto(`/groups/${group.id}`);
  await scrollDown(b);
  const bMembers = b.getByRole("button", { name: /^Members/ });
  if ((await bMembers.getAttribute("aria-expanded")) === "false") await bMembers.evaluate((el: HTMLElement) => el.click());
  await expect(b.getByRole("button", { name: "Options for Alex Rivera" })).toBeVisible();
  await b.getByRole("button", { name: "Options for you" }).click();
  await b.getByRole("menuitem", { name: "Leave group" }).click();
  const leaveDialog = b.getByRole("dialog", { name: "Leave this group?" });
  await expectFullyVisible(b, leaveDialog.getByRole("button", { name: "Hand over and leave" }));
  await leaveDialog.getByRole("button", { name: "Hand over and leave" }).click();
  await expect(leaveDialog.getByText("Pick who'll own the group.")).toBeVisible();
  await leaveDialog.getByLabel(/New owner/).selectOption({ label: "Casey Diaz" });
  await leaveDialog.getByRole("button", { name: "Hand over and leave" }).click();
  await expect(b).toHaveURL(/\/$/);
  await expect(b.getByRole("link", { name: /Book club/ })).toHaveCount(0);

  // Alex leaves as a regular member; Casey, last, leaves and archives it.
  await api(alex, `/api/groups/${group.id}/members/${alex.id}`, undefined, "DELETE");
  const c = casey.page;
  await c.goto(`/groups/${group.id}`);
  const cMembers = c.getByRole("button", { name: /^Members/ });
  if ((await cMembers.getAttribute("aria-expanded")) === "false") await cMembers.click();
  await c.getByRole("button", { name: "Options for you" }).click();
  await c.getByRole("menuitem", { name: "Leave group" }).click();
  const lastDialog = c.getByRole("dialog", { name: "Leave this group?" });
  await expect(lastDialog).toContainText("You're the last one here, so leaving archives the group.");
  await lastDialog.getByRole("button", { name: "Leave and archive" }).click();
  await expect(c).toHaveURL(/\/$/);
  await expect(c.getByRole("link", { name: /Book club/ })).toHaveCount(0);
});
