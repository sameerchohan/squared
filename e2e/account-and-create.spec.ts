import { expect, test } from "@playwright/test";
import { api, expectFullyVisible, expectNoSideways, joinViaLink, person } from "./helpers";

test("create a group: Payment app by default, swapping explained, never zero options", async ({ browser }) => {
  const me = await person(browser, "Casey");
  const page = me.page;
  await page.goto("/");
  await expectNoSideways(page);

  const picker = page.getByRole("group", { name: "How will this group settle up?" });
  await expect(picker.getByRole("checkbox", { name: /Payment app/ })).toBeChecked();
  await expect(picker.getByRole("checkbox", { name: /Trust/ })).not.toBeChecked();
  // Stripe is off on this server, so bank transfer isn't offered at all.
  await expect(picker.getByText("Bank transfer (ACH)")).toHaveCount(0);

  await picker.getByText("Trust", { exact: true }).click();
  await expect(picker.getByRole("checkbox", { name: /Trust/ })).toBeChecked();
  await expect(picker.getByRole("checkbox", { name: /Payment app/ })).not.toBeChecked();
  await expect(picker).toContainText("Switched to Trust.");

  await picker.getByText("Trust", { exact: true }).click();
  await expect(picker.getByRole("checkbox", { name: /Trust/ })).toBeChecked();
  await expect(picker).toContainText("Pick at least one.");

  // Keyboard: Space toggles the focused option.
  await picker.getByRole("checkbox", { name: /Payment app/ }).focus();
  await page.keyboard.press("Space");
  await expect(picker.getByRole("checkbox", { name: /Payment app/ })).toBeChecked();

  await page.getByLabel("Group name").fill("Lake house");
  await page.getByRole("button", { name: "Create group" }).click();
  await expect(page.getByText("Group created.")).toBeVisible();
  const { groups } = await api(me, "/api/groups");
  const created = groups.find((g: { name: string }) => g.name === "Lake house");
  const detail = await api(me, `/api/groups/${created.id}`);
  expect(detail.group.settlementOptions).toEqual(["payment_app"]);
});

test("the account page cleans what people type, explains what it can't, and tests the links", async ({ browser }) => {
  const me = await person(browser, "Dana");
  const page = me.page;
  await page.goto("/");
  await page.getByRole("button", { name: "Your profile and settings" }).click();
  await page.getByRole("menuitem", { name: "Account and payment details" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText("Only people in your groups see these, and only when they're paying you.")).toBeVisible();
  await expectNoSideways(page);

  await page.getByRole("textbox", { name: "Venmo username", exact: true }).fill("@ab");
  await page.getByRole("textbox", { name: "Cash App $cashtag", exact: true }).click();
  await expect(page.getByText("Venmo usernames are 5–30 letters, numbers, hyphens or underscores.")).toBeVisible();

  await page.getByRole("textbox", { name: "Venmo username", exact: true }).fill(" @Dana-Pays ");
  await page.getByRole("textbox", { name: "Cash App $cashtag", exact: true }).fill("$danapays");
  await page.getByRole("textbox", { name: "Phone", exact: true }).fill("(281) 555-0123");
  await page.getByRole("textbox", { name: "Zelle email or phone", exact: true }).fill("Dana@Example.com");
  await expect(page.getByRole("link", { name: "Test your Venmo username (opens your profile)" })).toHaveAttribute(
    "href",
    "https://venmo.com/Dana-Pays"
  );
  await expect(page.getByRole("link", { name: "Test your Cash App $cashtag (opens your profile)" })).toHaveAttribute(
    "href",
    "https://cash.app/$danapays"
  );
  await page.getByLabel("Preferred app").selectOption("cashapp");
  const save = page.getByRole("button", { name: "Save" });
  await save.scrollIntoViewIfNeeded();
  await expectFullyVisible(page, save);
  await save.click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();

  // Shown back cleaned, and stored that way.
  await expect(page.getByRole("textbox", { name: "Venmo username", exact: true })).toHaveValue("Dana-Pays");
  await expect(page.getByRole("textbox", { name: "Phone", exact: true })).toHaveValue("+12815550123");
  await expect(page.getByRole("textbox", { name: "Zelle email or phone", exact: true })).toHaveValue("dana@example.com");
  const { handles } = await api(me, "/api/me/payment-handles");
  expect(handles).toEqual({
    venmoUsername: "Dana-Pays",
    cashappCashtag: "danapays",
    phoneE164: "+12815550123",
    zelleContact: "dana@example.com",
    preferredPaymentApp: "cashapp",
  });
});

test("the account page's back link only ever goes to a group", async ({ browser }) => {
  const me = await person(browser, "Eli");
  await me.page.goto("/account?return=https://evil.example.com");
  await expect(me.page.getByRole("link", { name: "All groups" })).toHaveAttribute("href", "/");
  await me.page.goto("/account?return=//evil.example.com/groups/x");
  await expect(me.page.getByRole("link", { name: "All groups" })).toHaveAttribute("href", "/");
});

test("the dashboard says how many payments are waiting for you", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await api(alex, "/api/me/payment-handles", { venmoUsername: "alex-venmo" }, "PATCH");
  const { group } = await api(alex, "/api/groups", { name: "Badge trip" });
  await joinViaLink(alex, group.id, [blair]);
  await api(alex, `/api/groups/${group.id}/expenses`, {
    description: "Tickets",
    amountCents: 4000,
    split: { type: "exact", shares: [{ userId: alex.id, amountCents: 2000 }, { userId: blair.id, amountCents: 2000 }] },
  });
  await api(blair, `/api/groups/${group.id}/settlements`, { toUser: alex.id, amountCents: 2000, method: "payment_app", paymentApp: "venmo" });

  await alex.page.goto("/");
  await expect(alex.page.getByText("1 payment to confirm")).toBeVisible();
  await expect(alex.page.getByText("1 to confirm")).toBeVisible();
  await expectNoSideways(alex.page);
});

test("the avatar opens a profile menu with the theme and signing out", async ({ browser }) => {
  const me = await person(browser, "Robin Park");
  const page = me.page;
  await page.goto("/");
  // No theme switch in the header any more.
  await expect(page.getByRole("radiogroup", { name: "Color theme" })).toHaveCount(0);

  const profile = page.getByRole("button", { name: "Your profile and settings" });
  await profile.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Your profile and settings" });
  await expectFullyVisible(page, menu);
  await expect(menu).toContainText(me.email);
  await expect(menu.getByRole("menuitem", { name: "Account and payment details" })).toBeFocused();
  await expect(menu.getByRole("menuitemradio", { name: "System" })).toHaveAttribute("aria-checked", "true");

  // Picking Dark applies at once, keeps the menu open, and lasts across a reload.
  await menu.getByRole("menuitemradio", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(menu.getByRole("menuitemradio", { name: "Dark" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(profile).toBeFocused();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await profile.click();
  await menu.getByRole("menuitemradio", { name: "System" }).click();
  await expect(page.locator("html")).not.toHaveAttribute("data-theme", /./);

  // A click elsewhere closes it; signing out is in it too.
  await page.mouse.click(5, 400);
  await expect(menu).toBeHidden();
  await expectNoSideways(page);
  await profile.click();
  await menu.getByRole("menuitem", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login/);
});
