import { expect, test } from "@playwright/test";
import { mintVerifyToken } from "../src/server/email-verification";
import { person } from "./helpers";

// The server logs or emails the link; the test signs the same link itself
// with the server's secret, which CI and the local run share.
test("a new account confirms its email once, from the dashboard notice", async ({ browser }) => {
  test.skip(!process.env.JWT_SECRET, "needs the server's JWT_SECRET to sign a link");
  const me = await person(browser, "Vera");
  const page = me.page;
  await page.goto("/");
  const notice = page.getByRole("region", { name: "Confirm your email" });
  await expect(notice).toContainText(`We sent a link to ${me.email}`);
  await notice.getByRole("button", { name: "Send the link again" }).click();
  await expect(notice).toContainText(`Sent. Check ${me.email} for the link.`);

  const token = await mintVerifyToken({ id: me.id, email: me.email });
  await page.goto(`/verify-email?token=${encodeURIComponent(token)}`);
  // The token doesn't stay in the address bar.
  await expect(page).toHaveURL(/\/verify-email\?result=verified$/);
  await expect(page.getByRole("heading", { name: "Email confirmed" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("region", { name: "Confirm your email" })).toHaveCount(0);
});

test("a bad link says so, without saying why", async ({ browser }) => {
  const me = await person(browser, "Wes");
  await me.page.goto("/verify-email?token=not-a-real-token");
  await expect(me.page).toHaveURL(/\/verify-email\?result=invalid$/);
  await expect(me.page.getByRole("heading", { name: "That link didn't work" })).toBeVisible();
});
