import { test, expect, sel, settledPath } from "./fixtures";

// Where each kind of visitor lands, with and without a session cookie.

test.describe("without a session cookie", () => {
  test("home shows the Connect with Strava page", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator(sel.connectHero)).toBeVisible();
    await expect(page.locator('img[src="/btn_strava_connect_with_orange.png"]')).toBeVisible();
    expect(await page.context().cookies()).toEqual([]);
  });

  for (const path of ["/dashboard", "/setup", "/processing"]) {
    test(`${path} sends you to the home page`, async ({ page }) => {
      await page.goto(path);
      await expect(page).toHaveURL(/\/$/);
      await expect(page.locator(sel.connectHero)).toBeVisible();
    });
  }

  test("an unknown page sends you to the home page", async ({ page }) => {
    await page.goto("/no-such-page");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator(sel.connectHero)).toBeVisible();
  });

  test("opening an API URL in the browser sends you to the home page, not JSON", async ({ page }) => {
    await page.goto("/api/bikes");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator(sel.connectHero)).toBeVisible();
  });

  test("public pages (privacy, terms) open normally", async ({ page }) => {
    for (const path of ["/privacy", "/terms"]) {
      await page.goto(path);
      expect(await settledPath(page)).toBe(path);
    }
  });
});

test.describe("with a valid session cookie", () => {
  test("home goes to the dashboard and greets the rider", async ({ page, users, signIn }) => {
    await signIn(users.synced);
    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText(users.synced.name)).toBeVisible();
  });

  test("an unknown page goes to the dashboard", async ({ page, users, signIn }) => {
    await signIn(users.synced);
    await page.goto("/no-such-page");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("an unknown API URL in the browser goes to the dashboard", async ({ page, users, signIn }) => {
    await signIn(users.synced);
    await page.goto("/api/no-such-page");
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test("a rider with no bikes goes to setup", async ({ page, users, signIn }) => {
    await signIn(users.noBikes);
    await page.goto("/");
    await expect(page).toHaveURL(/\/setup$/);
    await expect(page.locator(sel.pageTitle)).toBeVisible();
  });

  test("a rider whose first sync is still running sees the processing screen", async ({ page, users, signIn }) => {
    await signIn(users.unsynced);
    await page.goto("/");
    await expect(page).toHaveURL(/\/processing$/);
    await expect(page.locator(sel.processing)).toBeVisible();
  });
});

test.describe("with a bad session cookie", () => {
  test("a forged cookie is treated as signed out", async ({ page, users, signIn }) => {
    await signIn(users.synced.token.slice(0, -4) + "AAAA");
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator(sel.connectHero)).toBeVisible();
  });

  test("a cookie for a deleted account is treated as signed out and cleared", async ({ page, users, signIn }) => {
    await signIn(users.gone);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator(sel.connectHero)).toBeVisible();
    const session = (await page.context().cookies()).find((c) => c.name === "session");
    expect(session, "the server should have cleared the dead session cookie").toBeUndefined();
  });
});
