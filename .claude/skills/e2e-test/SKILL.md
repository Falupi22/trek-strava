---
name: e2e-test
description: Browser tests for the CTC Bike Health web app with Playwright, in Chromium, Firefox, WebKit (Safari), an Android phone and an iPhone — signed in / signed out / bad session cookies, where each kind of visitor lands, Back-button history after redirects, the processing screen, and language/localStorage (stored, missing, invalid, blocked). Use after any change to apps/web routing, redirects, auth handling, the API client, i18n/language switching, or anything browser-specific, and when asked to test "in the browser", "with/without cookies", "with/without localStorage" or "in different browsers".
---

# Browser (end-to-end) tests

Playwright drives real browser engines against the **local Docker stack**. Tests live in
[e2e/](../../../e2e/); config in [e2e/playwright.config.ts](../../../e2e/playwright.config.ts).

## Run

```bash
docker compose up -d --build                 # stack must be up (web on 127.0.0.1:5174)
npm run test:e2e                             # all 5 browsers, ~3–4 min
npm run test:e2e -- --project=webkit         # one browser: chromium | firefox | webkit | mobile-chrome | mobile-safari
npm run test:e2e -- -g "localStorage"        # tests whose name matches
npx playwright show-report e2e/playwright-report   # HTML report (screenshots + traces of failures)
```

On this machine a Windows Postgres owns port 5432: prefix with `DB_PORT=5433` (see the
`smoke-test` skill for publishing the Docker db on 5433).

First time on a machine: `npm install` then `npx playwright install chromium firefox webkit`
(browsers go to `%LOCALAPPDATA%\ms-playwright`, not the repo).

**Run one suite at a time.** Two runs at once share the API's rate limits and each run's
teardown deletes *all* e2e users, breaking the other run.

## How it signs in without Strava

`global-setup.ts` runs [scripts/seed.mts](../../../e2e/scripts/seed.mts), which writes
throwaway users (`E2E …`, athlete ids ≥ 9.1e12) into the local database — per browser
project: `synced` (→ dashboard), `noBikes` (→ setup), `unsynced` (→ processing) and `gone`
(valid JWT, deleted user) — and signs real session JWTs with `SESSION_SECRET` from `.env`.
Tests put that token in the httpOnly `session` cookie (`signIn` fixture), exactly as the
OAuth callback would. No Strava call is made. Teardown deletes the users and the token file
(`e2e/.auth/`, gitignored). Local DB only: the seed script refuses non-local hosts.

`baseURL` must be the same origin as `CORS_ORIGIN` in `.env` (default `http://127.0.0.1:5174`):
the API redirects browsers there, and cookies only go to the host they were set for.
Override with `E2E_BASE_URL`.

## What's covered

| Spec | Checks |
|---|---|
| `session.spec.ts` | Signed out: home = Connect page; `/dashboard`, `/setup`, `/processing`, unknown pages and API URLs → home; public pages open. Signed in: → dashboard (greets rider), unknown page/API URL → dashboard, no bikes → setup, first sync running → processing. Forged cookie and deleted account → signed out; dead cookie is cleared |
| `navigation.spec.ts` | Back after every automatic redirect returns to the previous page (no bounce loop); `/processing` when already synced goes straight to the dashboard with no animation frame; while syncing it stays |
| `storage.spec.ts` | Default Hebrew/RTL; stored English → LTR; invalid stored value → Hebrew; switching persists across reload; **blocked localStorage** → page works, switch applies for the visit only, signed-in users still reach the dashboard; session token never readable by page scripts |

Every test also fails on any uncaught page error (`pageErrors` fixture). One exception:
WebKit reports a request it cancels during a navigation as "… due to access control checks";
that message alone is ignored.

## Writing tests

- Use the fixtures in `tests/fixtures.ts` (`users`, `signIn`, `blockStorage`,
  `watchForProcessing`, `sel`). Prefer stable selectors (classes/roles) over translated text,
  or assert both languages.
- Back-button tests must start on a real page (e.g. `/privacy`): Firefox doesn't keep a new
  tab's initial `about:blank` as a history entry.
- Never drive pages that call Strava for real (Strava login, "Connect" button click-through,
  sync button, gear list): they spend the shared 100 req / 15 min Strava budget.
- Need a new kind of user? Add it in `seed.mts` (per project) and to the `Users` type.
- Signed-out requests share one 100/min rate-limit bucket (all go through the Vite proxy), so
  keep `workers` modest; a sudden burst of 429s means too many signed-out page loads at once.
