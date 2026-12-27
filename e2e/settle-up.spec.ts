import { expect, test, type Page } from "@playwright/test";
import { api, expectFullyVisible, expectNoSideways, groupWithDebt, person, scrollDown, setHandles } from "./helpers";

const isPhone = () => test.info().project.name.startsWith("phone");

/**
 * Clicks without scrolling the page first, the way a person who has scrolled
 * down and taps a control would. Playwright's own click scrolls the target
 * into view, which is exactly the condition the scrolled-dialog bug needed
 * to stay hidden.
 */
async function clickInPlace(page: Page, name: string | RegExp) {
  await page.getByRole("button", { name }).first().evaluate((el: HTMLElement) => el.click());
}

/**
 * Types an amount one key at a time, as a person does. fill() sets the whole
 * value in one event, which hid a bug where each keystroke pulled focus out
 * of the field (engineering log 41).
 */
async function typeAmount(field: import("@playwright/test").Locator, text: string) {
  await field.click();
  await field.press("ControlOrMeta+a");
  await field.press("Backspace");
  await field.pressSequentially(text, { delay: 30 });
  await expect(field).toHaveValue(text);
  await expect(field).toBeFocused();
}

/** Follows a payment-app hand-off, on a phone (same tab) or a desktop (new tab). */
async function followHandoff(page: Page, click: () => Promise<void>, host: RegExp) {
  if (isPhone()) {
    await click();
    await page.waitForURL(host);
    const url = page.url();
    await page.goBack();
    return url;
  }
  const opened = page.context().waitForEvent("page");
  await click();
  const tab = await opened;
  await tab.waitForURL(host);
  const url = tab.url();
  await tab.close();
  return url;
}

test("pay on Cash App from a scrolled page, then the payee confirms", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await setHandles(alex, { cashappCashtag: "$alexpays", venmoUsername: "alex-pays" });
  const group = await groupWithDebt(alex, [blair]);

  const page = blair.page;
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText("Pay Alex")).toBeVisible();
  await expectNoSideways(page);

  // Opened while scrolled to the bottom: the dialog must still be on screen.
  await scrollDown(page);
  await clickInPlace(page, "Pay with an app");
  const dialog = page.getByRole("dialog", { name: "Pay Alex" });
  await expectFullyVisible(page, dialog);
  await expect(dialog.getByText("Squared doesn't move the money")).toBeVisible();
  await expect(dialog.getByLabel("Amount")).toHaveValue("20.60");

  const url = await followHandoff(page, () => dialog.getByRole("button", { name: "Pay with Cash App" }).click(), /cash\.app/);
  expect(url).toBe("https://cash.app/$alexpays/20.60");

  // Back on the group: the payment is waiting for Alex.
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText(/Waiting for Alex to confirm/)).toBeVisible();
  await expectNoSideways(page);

  // Alex sees it pinned at the top and confirms.
  const alexPage = alex.page;
  await alexPage.goto(`/groups/${group.id}`);
  const card = alexPage.getByRole("region", { name: /payment to confirm/i });
  await expect(card).toContainText("Blair says they sent you $20.60 on Cash App");
  await expect(card).toContainText("Only tap Got it once you see the money in Cash App.");
  await card.getByRole("button", { name: "Got it" }).click();
  await expect(card).toBeHidden();
  await expect(alexPage.getByText("Settled up").first()).toBeVisible();

  // History says who confirmed.
  await alexPage.getByRole("button", { name: /Payments/ }).click();
  await expect(alexPage.getByText("Cash App · Confirmed by you")).toBeVisible();

  await page.reload();
  await expect(page.getByText("Settled up").first()).toBeVisible();
});

test("the payee declines with a reason; the payer sees it and the debt is back", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await setHandles(alex, { venmoUsername: "alex-venmo" });
  const group = await groupWithDebt(alex, [blair]);
  await api(blair, `/api/groups/${group.id}/settlements`, { toUser: alex.id, amountCents: 1000, method: "payment_app", paymentApp: "venmo" });

  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  await clickInPlace(page, "Didn't get it");
  const dialog = page.getByRole("dialog", { name: "Didn't get it?" });
  await expectFullyVisible(page, dialog);
  await dialog.getByLabel("Something else").check();
  await dialog.getByLabel("What happened?").fill("Came through as $9");
  await dialog.getByRole("button", { name: "Didn't get it" }).click();
  await expect(dialog).toBeHidden();

  await blair.page.goto(`/groups/${group.id}`);
  await expect(blair.page.getByText("Pay Alex")).toBeVisible();
  await blair.page.getByRole("button", { name: /Payments/ }).click();
  await expect(blair.page.getByText("Venmo · Declined: Came through as $9")).toBeVisible();
});

test("the payer cancels a payment they didn't send", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await setHandles(alex, { venmoUsername: "alex-venmo" });
  const group = await groupWithDebt(alex, [blair]);
  await api(blair, `/api/groups/${group.id}/settlements`, { toUser: alex.id, amountCents: 2060, method: "payment_app", paymentApp: "venmo" });

  const page = blair.page;
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText(/Waiting for Alex to confirm \$20\.60 on Venmo/)).toBeVisible();
  await scrollDown(page);
  await clickInPlace(page, "Cancel this payment");
  const dialog = page.getByRole("dialog", { name: "Cancel this payment?" });
  await expectFullyVisible(page, dialog);
  await dialog.getByRole("button", { name: "Cancel payment" }).click();
  await expect(page.getByText("Pay Alex")).toBeVisible();
  await expect(page.getByText(/Waiting for Alex/)).toBeHidden();
});

test("Zelle: copy the details, then say it was sent", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await setHandles(alex, { zelleContact: "alex-zelle@example.com" });
  const group = await groupWithDebt(alex, [blair]);

  const page = blair.page;
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  await clickInPlace(page, "Pay with an app");
  const dialog = page.getByRole("dialog", { name: "Pay Alex" });
  await typeAmount(dialog.getByLabel("Amount"), "12.5");
  await dialog.getByRole("button", { name: "Pay with Zelle" }).click();
  await expectFullyVisible(page, dialog);
  await expect(dialog).toContainText("send $12.50 to alex-zelle@example.com");
  await expect(dialog.getByText("alex-zelle@example.com", { exact: true })).toBeVisible();
  await expect(dialog.getByText("12.50", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "I sent it" }).click();
  const sent = page.getByRole("dialog", { name: "Payment sent" });
  await expect(sent).toContainText("We've told Alex to expect $12.50 on Zelle.");
  await expectFullyVisible(page, sent);
  await sent.getByRole("button", { name: "Done" }).click();
  await expect(page.getByText(/Waiting for Alex to confirm \$12\.50 on Zelle/)).toBeVisible();
});

test("a recipient with no way to get paid: the payer is told, the payee is prompted", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair]);

  await blair.page.goto(`/groups/${group.id}`);
  await expect(blair.page.getByText("Alex hasn't added a way to get paid yet.")).toBeVisible();
  await expect(blair.page.getByRole("button", { name: "Pay with an app" })).toBeDisabled();
  await blair.page.getByRole("button", { name: "Remind them" }).click();
  await expect(blair.page.getByRole("status")).toContainText("We've emailed Alex to add how they get paid.");
  await expect(blair.page.getByRole("button", { name: "Remind them" })).toHaveCount(0);

  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  const banner = page.getByText(/Add your Venmo, Cash App or Zelle so people in/);
  await expect(banner).toBeVisible();
  await page.getByRole("link", { name: "Add how you get paid" }).click();
  await expect(page).toHaveURL(/\/account\?return=/);
  await page.getByRole("textbox", { name: "Venmo username", exact: true }).fill("@alex-venmo");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
  await page.getByRole("link", { name: "Back to the group" }).last().click();
  await expect(page).toHaveURL(new RegExp(`/groups/${group.id}$`));
  await expect(banner).toBeHidden();

  await blair.page.reload();
  await expect(blair.page.getByRole("button", { name: "Pay with an app" })).toBeEnabled();
});

test("the payee can dismiss the add-your-details banner", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair]);
  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await page.getByRole("button", { name: "Dismiss" }).click();
  await expect(page.getByText(/Add your Venmo, Cash App or Zelle/)).toBeHidden();
  await page.reload();
  await expect(page.getByText("Pay Alex").or(page.getByText("Blair owes you"))).toBeVisible();
  await expect(page.getByText(/Add your Venmo, Cash App or Zelle/)).toBeHidden();
});

test("the payee requests the money on Venmo", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await setHandles(blair, { venmoUsername: "blair-venmo" });
  await setHandles(alex, { cashappCashtag: "alexpays" });
  const group = await groupWithDebt(alex, [blair]);

  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText("Blair owes you $20.60")).toBeVisible();
  const url = await followHandoff(page, () => page.getByRole("button", { name: "Request on Venmo" }).click(), /venmo\.com/);
  expect(url).toMatch(/^https:\/\/venmo\.com\/blair-venmo\?txn=charge&amount=20\.60&note=Squared/);
  if (!isPhone()) await expect(page.getByRole("status")).toContainText("When they pay, confirm it here.");
});

test("Trust: mark part of it paid", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair], { options: ["trust"] });

  const page = blair.page;
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByRole("button", { name: "Pay with an app" })).toHaveCount(0);
  await scrollDown(page);
  await clickInPlace(page, "I paid");
  const dialog = page.getByRole("dialog", { name: "Mark this as paid?" });
  await expectFullyVisible(page, dialog);
  await typeAmount(dialog.getByLabel("Amount"), "25");
  await expect(dialog.getByRole("alert")).toContainText("That's more than you owe ($20.60).");
  await expect(dialog.getByRole("button", { name: "Yes, I paid them" })).toBeDisabled();
  await typeAmount(dialog.getByLabel("Amount"), "10");
  await dialog.getByRole("button", { name: "Yes, I paid them" }).click();
  await expect(page.getByText("Pay Alex $10.60")).toBeVisible();
  await page.getByRole("button", { name: /Payments/ }).click();
  await expect(page.getByText("Paid outside Squared")).toBeVisible();
});

test("every new dialog works from the keyboard alone", async ({ browser }) => {
  test.skip(isPhone(), "Keyboard navigation is a desktop concern");
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await setHandles(alex, { venmoUsername: "alex-venmo" });
  const group = await groupWithDebt(alex, [blair]);

  const page = blair.page;
  await page.goto(`/groups/${group.id}`);
  const trigger = page.getByRole("button", { name: "Pay with an app" });
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Pay Alex" });
  await expect(dialog).toBeVisible();

  // Tab stays inside the dialog, whichever way round.
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Shift+Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }

  // Escape closes it, and focus goes back to what opened it.
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test("the creator changes how the group settles up; others can't", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair]);

  await blair.page.goto(`/groups/${group.id}`);
  await expect(blair.page.getByText(/This group settles up with Venmo, Cash App or Zelle/)).toBeVisible();
  await expect(blair.page.getByRole("button", { name: "Settle-up options" })).toHaveCount(0);

  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await scrollDown(page);
  await clickInPlace(page, "Settle-up options");
  const dialog = page.getByRole("dialog", { name: "Settle-up options" });
  await expectFullyVisible(page, dialog);
  await expect(dialog.getByText("Bank transfer (ACH)")).toHaveCount(0);
  await dialog.getByText("Trust", { exact: true }).click();
  await expect(dialog).toContainText("Switched to Trust.");
  await dialog.getByText("Trust", { exact: true }).click();
  await expect(dialog).toContainText("Pick at least one.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog.getByRole("status")).toContainText("Payments already waiting for confirmation aren't affected.");

  await blair.page.reload();
  await expect(blair.page.getByRole("button", { name: "I paid" })).toBeVisible();
  await expect(blair.page.getByRole("button", { name: "Pay with an app" })).toHaveCount(0);
});

test("the person owed records a payment made to them, and the debt clears", async ({ browser }) => {
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  const group = await groupWithDebt(alex, [blair], { options: ["payment_app"] });
  const page = alex.page;
  await page.goto(`/groups/${group.id}`);
  await expect(page.getByText("Blair owes you $20.60")).toBeVisible();
  await scrollDown(page);
  await page.getByRole("button", { name: "Record a payment made to me" }).evaluate((el: HTMLElement) => el.click());
  const dialog = page.getByRole("dialog", { name: "Record a payment made to you" });
  await expectFullyVisible(page, dialog.getByRole("button", { name: "Record payment" }));
  await expect(dialog.getByLabel("Who paid you?")).toHaveValue(blair.id);
  const amount = dialog.getByLabel(/Amount/);
  await expect(amount).toHaveValue("20.60");

  // Too much is refused before anything is sent; typed one key at a time.
  await amount.fill("");
  await amount.pressSequentially("25");
  await expect(dialog.getByText("That's more than Blair owes you here ($20.60).")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Record payment" })).toBeDisabled();
  await amount.fill("");
  await amount.pressSequentially("20.60");
  await dialog.getByRole("button", { name: "Record payment" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Recorded $20.60 from Blair.")).toBeVisible();
  await expectNoSideways(page);

  // Blair sees it settled, and who recorded it.
  await blair.page.goto(`/groups/${group.id}`);
  const payments = blair.page.getByRole("button", { name: /^Payments/ });
  if ((await payments.getAttribute("aria-expanded")) === "false") await payments.click();
  await expect(blair.page.getByText("Paid outside Squared · Recorded by Alex").first()).toBeVisible();
  await expect(blair.page.getByRole("button", { name: "Record a payment made to me" })).toHaveCount(0);
});
