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
  await page.getByRole("button", { name: "Make Blair Cho the owner" }).focus();
  await page.keyboard.press("Enter");
  const handDialog = page.getByRole("dialog", { name: "Make Blair Cho the owner?" });
  await expectFullyVisible(page, handDialog.getByRole("button", { name: "Make owner" }));
  await expect(handDialog).toContainText("You'll be a regular member.");
  await handDialog.getByRole("button", { name: "Make owner" }).click();
  await expect(page.getByText("Blair Cho owns Book club now.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Make .* the owner$/ })).toHaveCount(0);
  await expectNoSideways(page);

  // Blair, now the owner, has to name a successor to leave.
  const b = blair.page;
  await b.goto(`/groups/${group.id}`);
  await scrollDown(b);
  const bMembers = b.getByRole("button", { name: /^Members/ });
  if ((await bMembers.getAttribute("aria-expanded")) === "false") await bMembers.evaluate((el: HTMLElement) => el.click());
  await expect(b.getByRole("button", { name: "Make Alex Rivera the owner" })).toBeVisible();
  await b.getByRole("button", { name: "Leave this group" }).evaluate((el: HTMLElement) => el.click());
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
  await c.getByRole("button", { name: "Leave this group" }).evaluate((el: HTMLElement) => el.click());
  const lastDialog = c.getByRole("dialog", { name: "Leave this group?" });
  await expect(lastDialog).toContainText("You're the last one here, so leaving archives the group.");
  await lastDialog.getByRole("button", { name: "Leave and archive" }).click();
  await expect(c).toHaveURL(/\/$/);
  await expect(c.getByRole("link", { name: /Book club/ })).toHaveCount(0);
});
