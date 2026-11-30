import type { Browser, BrowserContext, Page, TestInfo } from "@playwright/test";
import { test, expect, sel } from "./fixtures";

// One rider signed in in two places (two tabs of one browser, or two browsers /
// devices), who then disconnects in one of them. Disconnect deletes the
// account, so the other place must stop showing the rider's data and end up
// signed out on the home page, without errors or a redirect loop.
//
// Each test deletes its own spare user (users.spare[i]); never reuse an index.

const DISCONNECT = /^(Disconnect|התנתקות)$/;

async function openDashboard(page: Page, name: string) {
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByText(name)).toBeVisible();
}

async function disconnect(page: Page) {
  await page.getByRole("button", { name: DISCONNECT }).click();
  const done = page.waitForResponse((r) => r.url().endsWith("/auth/disconnect"));
  await page.locator(".modal .btn-danger").click();
  expect((await done).status()).toBe(200);
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(sel.connectHero)).toBeVisible();
}

async function expectSignedOut(page: Page, name: string) {
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(sel.connectHero)).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
}

const sessionCookie = async (ctx: BrowserContext) =>
  (await ctx.cookies()).find((c) => c.name === "session");

/** A second, independent browser (own cookie jar) emulating the same device as the project. */
async function secondBrowser(browser: Browser, testInfo: TestInfo, token: string) {
  const u = testInfo.project.use;
  const ctx = await browser.newContext({
    baseURL: u.baseURL,
    viewport: u.viewport,
    userAgent: u.userAgent,
    deviceScaleFactor: u.deviceScaleFactor,
    isMobile: u.isMobile,
    hasTouch: u.hasTouch,
  });
  await ctx.addCookies([{ name: "session", value: token, url: u.baseURL!, httpOnly: true, sameSite: "Lax" }]);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    if (!/ due to access control checks\.$/.test(e.message)) errors.push(e.message);
  });
  return { ctx, page, errors };
}

/** What the browser does when the rider switches back to a tab that was in the background
 * (the event bubbles to window, where React Query listens for it). */
const returnToTab = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));

/** An in-page write that doesn't touch Strava: record a component replacement. */
async function saveComponentUpdate(page: Page) {
  await page.locator(".comp-foot .btn").first().click();
  const modal = page.locator(".modal");
  await modal.locator(".choice").first().click(); // bought at a Trek store? → next step
  await modal.locator(".choice").first().click(); // same component → date pickers
  await modal.locator("select").nth(1).selectOption({ index: 1 }); // year
  await modal.locator("select").nth(0).selectOption({ index: 1 }); // month
  await modal.locator(".btn-primary").click();
}

test.describe("two tabs in the same browser", () => {
  test("disconnect in one tab: the other tab is signed out when you return to it", async ({ page, context, users, signIn }) => {
    const u = users.spare[0];
    await signIn(u);
    const tabB = await context.newPage();
    await openDashboard(page, u.name);
    await openDashboard(tabB, u.name);

    await disconnect(page);
    expect(await sessionCookie(context), "cookie cleared for the whole browser").toBeUndefined();

    await tabB.bringToFront();
    await returnToTab(tabB);
    await expectSignedOut(tabB, u.name);
  });

  test("the other tab is signed out on its next action (saving a component update)", async ({ page, context, users, signIn }) => {
    const u = users.spare[1];
    await signIn(u);
    const tabB = await context.newPage();
    await openDashboard(page, u.name);
    await openDashboard(tabB, u.name);

    await disconnect(page);
    const api = tabB.waitForResponse((r) => r.url().includes("/components/") && r.request().method() !== "GET");
    await saveComponentUpdate(tabB);
    expect((await api).status(), "401, not 404/500").toBe(401);
    await expectSignedOut(tabB, u.name);
  });

  test("reloading the other tab lands on home; Back in either tab never shows the dashboard", async ({ page, context, users, signIn }) => {
    const u = users.spare[2];
    await signIn(u);
    const tabB = await context.newPage();
    await tabB.goto("/privacy"); // a real first history entry (Firefox drops about:blank)
    await openDashboard(page, u.name);
    await openDashboard(tabB, u.name);

    await disconnect(page);
    // A reload the page itself starts, as F5 does. Playwright's page.reload() in
    // Firefox leaves the reloaded entry in history even after location.replace(),
    // which a real reload doesn't (checked by hand: location.reload() is fine).
    await tabB.evaluate(() => location.reload());
    await expectSignedOut(tabB, u.name);

    // Tab A: Back from home goes to the (now dead) dashboard entry → bounced home.
    await page.goBack();
    await expectSignedOut(page, u.name);
    // Tab B: the dashboard entry was replaced by home, so Back goes to the page before it.
    await tabB.goBack();
    await expect(tabB).toHaveURL(/\/privacy$/);
  });
});

test.describe("two browsers (or devices)", () => {
  test("disconnect in one: the other keeps its cookie until its next request, then is signed out and the dead cookie cleared", async ({ page, browser, users, signIn }, testInfo) => {
    const u = users.spare[3];
    await signIn(u);
    const b = await secondBrowser(browser, testInfo, u.token);
    try {
      await openDashboard(page, u.name);
      await openDashboard(b.page, u.name);

      await disconnect(page);
      expect(await sessionCookie(b.ctx), "other browser still holds its cookie").toBeDefined();

      await b.page.reload();
      await expectSignedOut(b.page, u.name);
      expect(await sessionCookie(b.ctx), "dead cookie cleared").toBeUndefined();
      expect(b.errors).toEqual([]);
    } finally {
      await b.ctx.close();
    }
  });

  test("the other browser's in-page action is signed out, not an error", async ({ page, browser, users, signIn }, testInfo) => {
    const u = users.spare[4];
    await signIn(u);
    const b = await secondBrowser(browser, testInfo, u.token);
    try {
      await openDashboard(page, u.name);
      await openDashboard(b.page, u.name);

      await disconnect(page);
      const api = b.page.waitForResponse((r) => r.url().includes("/components/") && r.request().method() !== "GET");
      await saveComponentUpdate(b.page);
      expect((await api).status(), "401, not 404/500").toBe(401);
      await expectSignedOut(b.page, u.name);
      expect(b.errors).toEqual([]);
    } finally {
      await b.ctx.close();
    }
  });

  test("the other browser's old cookie gets 401 from the API for every call", async ({ page, browser, users, signIn }, testInfo) => {
    const u = users.spare[5];
    await signIn(u);
    const b = await secondBrowser(browser, testInfo, u.token);
    try {
      await openDashboard(page, u.name);
      await disconnect(page);
      for (const path of ["/auth/me", "/api/bikes", "/api/strava/summary"]) {
        const res = await b.ctx.request.get(path, { headers: { "sec-fetch-mode": "cors" } });
        expect(res.status(), path).toBe(401);
      }
      const res = await b.ctx.request.post("/api/bikes", {
        data: { brand: "X", model: "Y", purchaseYear: 2024, purchaseMonth: 1 },
        headers: { "sec-fetch-mode": "cors" },
      });
      expect(res.status(), "can't create data for a deleted account").toBe(401);
      // A second disconnect from the other browser is harmless too.
      const again = await b.ctx.request.post("/auth/disconnect", { headers: { "sec-fetch-mode": "cors" } });
      expect(again.status()).toBe(401);
    } finally {
      await b.ctx.close();
    }
  });

  test("the other browser watching the first sync is sent home by its polling", async ({ page, browser, users, signIn }, testInfo) => {
    const u = users.spareUnsynced;
    await signIn(u);
    const b = await secondBrowser(browser, testInfo, u.token);
    try {
      await b.page.goto("/processing");
      await expect(b.page.locator(sel.processing)).toBeVisible();

      // Disconnect through the API (the processing screen has no Disconnect button).
      const res = await page.request.post("/auth/disconnect");
      expect(res.status()).toBe(200);

      await expectSignedOut(b.page, u.name); // polls every 2 s
      expect(b.errors).toEqual([]);
    } finally {
      await b.ctx.close();
    }
  });
});
