import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from "@playwright/test";

let n = 0;
const run = Date.now().toString(36);

export type Person = { name: string; email: string; id: string; context: BrowserContext; page: Page };

/**
 * A signed-up person in their own browser context, as if on their own device.
 * Each gets a distinct x-forwarded-for, because the sign-up limit is per IP
 * and a test run signs up dozens of people from one machine.
 */
export async function person(browser: Browser, name: string): Promise<Person> {
  // The current project's device, viewport and colour scheme, which a context
  // made by hand doesn't otherwise get.
  const info = test.info();
  const { viewport, colorScheme, isMobile, hasTouch, userAgent, deviceScaleFactor } = info.project.use;
  const projectOptions = { viewport, colorScheme, isMobile, hasTouch, userAgent, deviceScaleFactor, baseURL: info.config.projects[0].use.baseURL ?? process.env.E2E_BASE_URL ?? "http://localhost:3100" };
  n += 1;
  const ip = `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${n % 250}`;
  const context = await browser.newContext({ ...projectOptions, extraHTTPHeaders: { "x-forwarded-for": ip } });
  // External payment apps are never really opened: any navigation to them is
  // answered locally, so the test can see where the app was sent.
  for (const host of ["https://venmo.com/**", "https://cash.app/**", "https://checkout.stripe.com/**"]) {
    await context.route(host, (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>external app</title>" }));
  }
  // The worker's index too: two workers started in the same millisecond share
  // `run`, and each counts `n` from zero, so the address alone could collide.
  const email = `e2e-${run}-w${info.workerIndex}-${n}@squared.test`;
  const res = await context.request.post("/api/auth/register", { data: { email, name, password: "e2e-password-123" } });
  expect(res.status(), await res.text()).toBe(201);
  const { user } = await res.json();
  const page = await context.newPage();
  return { name, email, id: user.id, context, page };
}

/** Everyone in `people` joins the group through its invite link, the way a group chat would. */
export async function joinViaLink(owner: Person, groupId: string, people: Person[]) {
  const { url } = await api(owner, `/api/groups/${groupId}/invite-link`, {});
  const code = new URL(url).pathname.split("/").pop()!;
  for (const p of people) await api(p, `/api/join/${code}`, {});
}

export async function api(p: Person, path: string, body?: unknown, method?: string) {
  const res = await p.context.request.fetch(path, {
    method: method ?? (body === undefined ? "GET" : "POST"),
    data: body,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok()) throw new Error(`${method ?? "POST"} ${path} -> ${res.status()}: ${JSON.stringify(json)}`);
  return json;
}

/** A group where each of `debtors` owes the owner `eachCents` + 60¢, padded with small expenses so the page scrolls. */
export async function groupWithDebt(owner: Person, debtors: Person[], opts: { options?: string[]; eachCents?: number; name?: string } = {}) {
  const { group } = await api(owner, "/api/groups", { name: opts.name ?? `E2E ${run}`, settlementOptions: opts.options ?? ["payment_app"] });
  await joinViaLink(owner, group.id, debtors);
  const each = opts.eachCents ?? 2000;
  const everyone = [owner, ...debtors];
  await api(owner, `/api/groups/${group.id}/expenses`, {
    description: "Dinner",
    amountCents: each * everyone.length,
    split: { type: "exact", shares: everyone.map((p) => ({ userId: p.id, amountCents: each })) },
  });
  // Enough history that the page is long, so dialogs get opened scrolled down.
  for (let i = 0; i < 6; i++) {
    await api(owner, `/api/groups/${group.id}/expenses`, {
      description: `Even split ${i + 1}`,
      amountCents: 10 * everyone.length,
      split: { type: "exact", shares: everyone.map((p) => ({ userId: p.id, amountCents: 10 })) },
    });
  }
  return group as { id: string; name: string };
}

export async function setHandles(p: Person, handles: Record<string, string | null>) {
  return api(p, "/api/me/payment-handles", handles, "PATCH");
}

/** The whole element is on screen, not merely in the DOM. */
export async function expectFullyVisible(page: Page, locator: Locator) {
  await expect(locator).toBeVisible();
  // Measure where it comes to rest: a phone sheet rises 16px into place, and
  // a box taken mid-animation would fail a sheet that ends up fine, or pass
  // one that doesn't.
  // Every animation on the page, not just the element's own: the rise runs on
  // the sheet that *contains* the button, so waiting on the button alone
  // measured it mid-rise on a slow CI runner (engineering log 50).
  // Only animations that end: a loading shimmer repeats forever, and is
  // cancelled (rejecting its promise) the moment the content arrives.
  await locator.evaluate((el) =>
    Promise.all(
      el.ownerDocument
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => undefined))
    )
  );
  const box = await locator.boundingBox();
  const viewport = page.viewportSize()!;
  expect(box, "element has no box").not.toBeNull();
  expect(box!.y, "top edge is above the screen").toBeGreaterThanOrEqual(-1);
  expect(box!.x, "left edge is off screen").toBeGreaterThanOrEqual(-1);
  expect(box!.y + box!.height, "bottom edge is below the screen").toBeLessThanOrEqual(viewport.height + 1);
  expect(box!.x + box!.width, "right edge is off screen").toBeLessThanOrEqual(viewport.width + 1);
}

/** The page has been scrolled well down, the condition that once broke every dialog. */
export async function scrollDown(page: Page) {
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(200);
}

/** No horizontal scrolling: nothing pushed past the edge of a phone screen. */
export async function expectNoSideways(page: Page) {
  // Against the device's own width, not window.innerWidth: a phone (isMobile)
  // widens its layout viewport to fit content that overflows, so innerWidth
  // grows with the bug and the difference stays zero (engineering log 52).
  const width = page.viewportSize()!.width;
  const overflow = await page.evaluate((w) => document.documentElement.scrollWidth - w, width);
  expect(overflow, "page scrolls sideways").toBeLessThanOrEqual(1);
}
