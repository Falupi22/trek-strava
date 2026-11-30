import { test, expect, sel, watchForProcessing, sawProcessing } from "./fixtures";

// Automatic redirects must not trap the Back button, and /processing must not
// replay its animation once the first sync is done.
//
// Each Back test starts on a real page (/privacy): Firefox doesn't keep a new
// tab's initial about:blank as a history entry, so Back would have nowhere to go.

test.describe("Back button after a redirect", () => {
  test("signed in: Back from the dashboard returns to the previous page", async ({ page, users, signIn }) => {
    await signIn(users.synced);
    await page.goto("/privacy");
    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/privacy$/);
  });

  test("signed in: Back after an unknown page returns to the previous page", async ({ page, users, signIn }) => {
    await signIn(users.synced);
    await page.goto("/privacy");
    await page.goto("/no-such-page");
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goBack();
    await expect(page).toHaveURL(/\/privacy$/);
  });

  test("signed out: Back after being sent home from /dashboard returns to the previous page", async ({ page }) => {
    await page.goto("/privacy");
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator(sel.connectHero)).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(/\/privacy$/);
  });
});

test.describe("processing screen", () => {
  test("already synced: /processing goes straight to the dashboard, no animation", async ({ page, users, signIn }) => {
    await signIn(users.synced);
    await watchForProcessing(page);
    await page.goto("/processing");
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await sawProcessing(page), "the processing animation flashed").toBe(false);
  });

  test("first sync still running: /processing shows the animation and stays", async ({ page, users, signIn }) => {
    await signIn(users.unsynced);
    await page.goto("/processing");
    await expect(page.locator(sel.processing)).toBeVisible();
    await page.waitForTimeout(3_000); // longer than one poll (2 s)
    await expect(page).toHaveURL(/\/processing$/);
  });
});
