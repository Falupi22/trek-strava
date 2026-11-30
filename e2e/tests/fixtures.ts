import { test as base, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { USERS_FILE } from "../global-setup";

export interface SeedUser {
  id: string;
  name: string;
  token: string;
}

/** Users seeded for the current browser project (see e2e/scripts/seed.mts). */
export interface Users {
  /** Has a bike and synced ride totals → lands on the dashboard. */
  synced: SeedUser;
  /** Signed in, no bikes yet → lands on setup. */
  noBikes: SeedUser;
  /** Has a bike, first sync not finished → lands on processing. */
  unsynced: SeedUser;
  /** Valid session token for a user that has since been deleted. */
  gone: SeedUser;
  /** Synced users that a test may disconnect (delete). Each test uses its own index. */
  spare: SeedUser[];
  /** Like spare, but first sync not finished → processing. */
  spareUnsynced: SeedUser;
}

export const test = base.extend<{
  users: Users;
  /** Puts a session cookie in the browser, exactly as the OAuth callback does. */
  signIn: (who: SeedUser | string) => Promise<void>;
  /** Uncaught page errors. Checked automatically: any error fails the test. */
  pageErrors: string[];
}>({
  users: async ({}, use, testInfo) => {
    const all = JSON.parse(readFileSync(USERS_FILE, "utf8"));
    await use(all[testInfo.project.name]);
  },

  signIn: async ({ context, baseURL }, use) => {
    await use(async (who) => {
      await context.addCookies([
        {
          name: "session",
          value: typeof who === "string" ? who : who.token,
          url: baseURL!,
          httpOnly: true,
          sameSite: "Lax",
        },
      ]);
    });
  },

  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (e) => {
        // WebKit (Safari) reports a request it cancelled because the page was
        // navigating away (our 401 → location.replace("/")) as this error.
        // It isn't a failure: the redirect itself is asserted by each test.
        // Only this message is ignored (WebKit sometimes drops its "Fetch API
        // cannot load" prefix); a real CORS problem would also break the page
        // content the tests check.
        if (/ due to access control checks\.$/.test(e.message)) return;
        errors.push(e.message);
      });
      await use(errors);
      expect(errors, "uncaught errors in the page").toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

// ── Page helpers ──────────────────────────────────────────────────────

export const sel = {
  connectHero: "h1.hero-title",
  /** Only the processing screen has this progress bar. */
  processing: ".progress",
  pageTitle: "h1.page-title",
  langSwitch: "button.lang-switch",
};

/** Makes localStorage and sessionStorage throw, as in a locked-down or private browser. */
export async function blockStorage(page: Page) {
  await page.addInitScript(() => {
    const deny = () => {
      throw new DOMException("The operation is insecure.", "SecurityError");
    };
    Object.defineProperty(window, "localStorage", { configurable: true, get: deny });
    Object.defineProperty(window, "sessionStorage", { configurable: true, get: deny });
  });
}

/** Records whether the processing animation was ever rendered, even for a moment. */
export async function watchForProcessing(page: Page) {
  await page.addInitScript(() => {
    (window as any).__sawProcessing = false;
    new MutationObserver(() => {
      if (document.querySelector(".progress")) (window as any).__sawProcessing = true;
    }).observe(document, { childList: true, subtree: true });
  });
}

export const sawProcessing = (page: Page) => page.evaluate(() => (window as any).__sawProcessing as boolean);

/** The path the browser ended up on, once it has settled. */
export async function settledPath(page: Page): Promise<string> {
  await page.waitForLoadState("networkidle");
  return new URL(page.url()).pathname;
}
