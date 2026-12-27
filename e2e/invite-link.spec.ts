import { expect, test, type Page } from "@playwright/test";
import { api, expectFullyVisible, expectNoSideways, groupWithDebt, person, scrollDown } from "./helpers";

async function clickInPlace(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name }).first().evaluate((el: HTMLElement) => el.click());
}

test("share the link; a new person signs up from it and lands in the group", async ({ browser }) => {
  const alex = await person(browser, "Alex Rivera");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair], { name: "Cabo 2027" });

  // Alex opens Invite people from a scrolled-down page.
  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  await clickInPlace(page, "Invite people");
  const dialog = page.getByRole("dialog", { name: "Invite people to Cabo 2027" });
  await expectFullyVisible(page, dialog);
  const linkBox = dialog.getByRole("textbox", { name: "Invite link" });
  await expect(linkBox).toHaveValue(/\/join\/[A-Za-z0-9_-]{32}$/);
  const url = await linkBox.inputValue();
  // Blair came in through this link when the group was set up.
  await expect(dialog.getByRole("status")).toContainText("1 of 25 people have used it");
  await dialog.getByRole("button", { name: "Show QR code" }).click();
  await expect(dialog.getByRole("img", { name: /QR code that opens the invite link/ })).toBeVisible();
  await expectNoSideways(page);
  await page.keyboard.press("Escape");

  // Someone with no account opens it.
  const info = test.info();
  const stranger = await browser.newContext({ ...info.project.use, baseURL: info.project.use.baseURL ?? "http://localhost:3100" });
  const s = await stranger.newPage();
  await s.goto(new URL(url).pathname);
  // Scoped to the page: the same words are also in its <title> now, for link previews.
  await expect(s.getByRole("main").getByText("Alex R. invited you to")).toBeVisible();
  await expect(s.getByRole("heading", { name: "Cabo 2027" })).toBeVisible();
  await expect(s.getByText("Blair")).toHaveCount(0);
  await s.getByRole("link", { name: "Create an account to join" }).click();
  await expect(s).toHaveURL(/\/register\?next=%2Fjoin%2F/);
  await s.getByLabel("Name").fill("Casey New");
  await s.getByLabel("Email").fill(`e2e-link-${Date.now()}@squared.test`);
  await s.getByLabel("Password").fill("e2e-password-123");
  await s.getByRole("button", { name: /Create account/ }).click();
  await expect(s).toHaveURL(new RegExp(`/groups/${group.id}$`));
  // A pop-up says they're in: fully on screen, gone on its own, not back on reload.
  const toast = s.getByRole("status").filter({ hasText: "You've been added to Cabo 2027" });
  await expectFullyVisible(s, toast);
  await expectNoSideways(s);
  await expect(toast).toBeHidden({ timeout: 9000 });
  await s.reload();
  await expect(s.getByRole("heading", { name: /Cabo 2027/ }).first()).toBeVisible();
  await expect(s.getByText("You've been added to Cabo 2027")).toHaveCount(0);
  await stranger.close();

  // Blair, already signed in elsewhere, would just be taken in; Alex sees the use counted.
  await page.reload();
  await clickInPlace(page, "Invite people");
  await expect(page.getByRole("dialog").getByRole("status")).toContainText("2 of 25 people have used it");
});

test("a signed-in person joins the moment they open the link", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const dana = await person(browser, "Dana");
  const group = await groupWithDebt(alex, [], { name: "Ski house" });
  await alex.page.goto(`/groups/${group.id}`);
  await alex.page.getByRole("button", { name: "Invite people" }).first().click();
  const url = await alex.page.getByRole("textbox", { name: "Invite link" }).inputValue();

  await dana.page.goto(new URL(url).pathname);
  await expect(dana.page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  await expect(dana.page.getByText("You've been added to Ski house")).toBeVisible();
  // The ?joined=1 that showed the banner is gone from the address bar.
  expect(dana.page.url()).not.toContain("joined");
});

test("the creator resets the link and the old one stops working", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const eli = await person(browser, "Eli");
  const group = await groupWithDebt(alex, [], { name: "Reset me" });
  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Invite people" }).first().click();
  const dialog = page.getByRole("dialog");
  const old = await dialog.getByRole("textbox", { name: "Invite link" }).inputValue();
  await dialog.getByRole("button", { name: "Reset link" }).click();
  await dialog.getByRole("button", { name: "Reset link" }).click();
  await expect(dialog.getByRole("textbox", { name: "Invite link" })).not.toHaveValue(old);

  await eli.page.goto(new URL(old).pathname);
  await expect(eli.page.getByRole("heading", { name: "This link doesn't work" })).toBeVisible();
});

test("a chat app's link preview says it's an invite, and fetching it joins nobody", async ({ browser, request }) => {
  const alex = await person(browser, "Alex Rivera");
  const blair = await person(browser, "Blair");
  const { group } = await api(alex, "/api/groups", { name: "Cabo 2027" });
  const { url } = await api(alex, `/api/groups/${group.id}/invite-link`, {});
  const path = new URL(url).pathname;

  // What iMessage does: fetch the page and its image, signed out, no JavaScript.
  const html = await (await request.get(path, { headers: { "user-agent": "facebookexternalhit/1.1" } })).text();
  expect(html).toContain('<meta property="og:title" content="Alex R. invited you to Cabo 2027"/>');
  expect(html).toContain('name="robots" content="noindex, nofollow"');
  const image = html.match(/property="og:image" content="([^"]+)"/)![1];
  const png = await request.get(new URL(image).pathname + new URL(image).search);
  expect(png.status()).toBe(200);
  expect(png.headers()["content-type"]).toBe("image/png");

  // So does a signed-in person's phone fetching the preview: still nobody joins.
  const fetched = await blair.context.request.get(path);
  expect(fetched.ok()).toBe(true);
  const overview = await api(alex, `/api/groups/${group.id}/overview`);
  expect(overview.members.map((m: { id: string }) => m.id)).not.toContain(blair.id);
  const link = await api(alex, `/api/groups/${group.id}/invite-link`, {});
  expect(link.url).toBe(url);
  expect(link.useCount).toBe(0);

  // A dead link previews as one, without saying why.
  const dead = await (await request.get("/join/not-a-real-code")).text();
  expect(dead).toContain('<meta property="og:title" content="Squared invite"/>');
  expect(dead).not.toContain("Cabo");
});
