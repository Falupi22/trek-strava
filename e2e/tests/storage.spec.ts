import { test, expect, sel, blockStorage } from "./fixtures";

// The language choice is the only thing kept in localStorage. The app must
// default to Hebrew, remember a choice, and keep working when storage is
// unavailable (private modes, strict privacy settings, embedded browsers).

const html = (page: import("@playwright/test").Page) => page.locator("html");

test.describe("language and localStorage", () => {
  test("nothing stored: Hebrew, right-to-left", async ({ page }) => {
    await page.goto("/");
    await expect(html(page)).toHaveAttribute("lang", "he");
    await expect(html(page)).toHaveAttribute("dir", "rtl");
    await expect(page.locator(sel.langSwitch)).toHaveText("English");
  });

  test("English stored: English, left-to-right", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("lang", "en"));
    await page.goto("/");
    await expect(html(page)).toHaveAttribute("lang", "en");
    await expect(html(page)).toHaveAttribute("dir", "ltr");
  });

  test("an invalid stored value falls back to Hebrew", async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem("lang", "xx"));
    await page.goto("/");
    await expect(html(page)).toHaveAttribute("lang", "he");
  });

  test("switching language is saved and survives a reload", async ({ page }) => {
    await page.goto("/");
    await page.locator(sel.langSwitch).click();
    await expect(html(page)).toHaveAttribute("lang", "en");
    expect(await page.evaluate(() => localStorage.getItem("lang"))).toBe("en");
    await page.reload();
    await expect(html(page)).toHaveAttribute("lang", "en");
    await expect(html(page)).toHaveAttribute("dir", "ltr");
  });

  test("localStorage blocked: the page still works and switching applies for the visit", async ({ page }) => {
    await blockStorage(page);
    await page.goto("/");
    await expect(page.locator(sel.connectHero)).toBeVisible();
    await expect(html(page)).toHaveAttribute("lang", "he");
    await page.locator(sel.langSwitch).click();
    await expect(html(page)).toHaveAttribute("lang", "en");
    await page.reload(); // couldn't be saved, so back to the default
    await expect(html(page)).toHaveAttribute("lang", "he");
  });

  test("localStorage blocked: signed-in riders still reach the dashboard (session is a cookie)", async ({ page, users, signIn }) => {
    await blockStorage(page);
    await signIn(users.synced);
    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByText(users.synced.name)).toBeVisible();
  });

  test("the session token is never readable by page scripts", async ({ page, users, signIn }) => {
    await signIn(users.synced);
    await page.goto("/dashboard");
    await expect(page.getByText(users.synced.name)).toBeVisible();
    const visible = await page.evaluate(() => ({
      cookie: document.cookie,
      storage: JSON.stringify({ ...localStorage }),
    }));
    expect(visible.cookie).not.toContain("session=");
    expect(visible.storage).not.toContain(users.synced.token);
  });
});
