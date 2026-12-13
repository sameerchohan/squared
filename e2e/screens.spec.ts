import { test } from "@playwright/test";
import { api, groupWithDebt, person, setHandles } from "./helpers";

// Screenshots for a person to look at, not assertions: run with SCREENS=1.
test.skip(!process.env.SCREENS, "screenshots only on request");

test("key settle-up screens", async ({ browser }) => {
  const tag = test.info().project.name;
  const shot = (page: import("@playwright/test").Page, name: string) =>
    page.screenshot({ path: `e2e/.screens/${tag}-${name}.png`, fullPage: false });
  const alex = await person(browser, "Alex");
  const blair = await person(browser, "Blair");
  await setHandles(alex, { venmoUsername: "alex-venmo", cashappCashtag: "alexpays", zelleContact: "alex@example.com", preferredPaymentApp: "venmo" });
  await setHandles(blair, { venmoUsername: "blair-venmo" });
  const group = await groupWithDebt(alex, [blair], { name: "Austin trip" });

  await blair.page.goto(`/groups/${group.id}`);
  await shot(blair.page, "1-payer-group");
  await blair.page.getByRole("button", { name: "Pay with an app" }).click();
  await blair.page.getByRole("button", { name: /Pay with Venmo/ }).waitFor();
  await shot(blair.page, "2-pay-dialog");
  await blair.page.keyboard.press("Escape");

  await api(blair, `/api/groups/${group.id}/settlements`, { toUser: alex.id, amountCents: 2060, method: "payment_app", paymentApp: "venmo" });
  await blair.page.reload();
  await shot(blair.page, "3-payer-waiting");
  await alex.page.goto(`/groups/${group.id}`);
  await shot(alex.page, "4-payee-confirm");
  await alex.page.getByRole("button", { name: "Didn't get it" }).click();
  await shot(alex.page, "5-decline-dialog");
  await alex.page.keyboard.press("Escape");
  await alex.page.getByRole("button", { name: "Settle-up options" }).click();
  await shot(alex.page, "6-settings-dialog");
  await alex.page.keyboard.press("Escape");
  await alex.page.goto("/account");
  await shot(alex.page, "7-account");
  await alex.page.goto("/");
  await shot(alex.page, "8-dashboard");
});
