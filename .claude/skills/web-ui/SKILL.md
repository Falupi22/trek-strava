---
name: web-ui
description: Build or change CTC Bike Health's React UI (apps/web) — bilingual strings in the en/he i18n dictionaries with Hebrew as the default RTL language, RTL-safe CSS, month/year pickers and date strings that don't shift across time zones, TanStack Query data flow, and the Strava attribution in the layout. Use for any page, component, copy, styling or form change in apps/web.
---

# Web UI (React 19 + Vite)

Pages in `apps/web/src/pages`, components in `src/components`, routes in `App.tsx`,
plain CSS in `src/index.css`. Server state via TanStack Query; no other global store.

## Strings: always both languages

- Every user-visible string goes in `src/i18n/en.ts` **and** `src/i18n/he.ts`. `en` defines the
  shape (`Dict = typeof en`), so a missing Hebrew key is a type error. Read with
  `const { t, fmt, lang } = useI18n();`.
- **Hebrew is the default** (`DEFAULT_LANG = "he"`). Write real Hebrew, not English placeholders;
  brand/product names (Strava, Trek, Garmin, CTC Bike Health) stay in Latin letters.
- Keys and stored values (component ids, `"Good"`, `"Trek"`) stay English; only display is
  translated. Component names come from `t.components[id]`, health labels from `t.health[label]`.
- Numbers through `fmt(n)` (locale separators). Parameterised strings are functions in the dict
  (e.g. `healthAria: (pct) => ...`).
- Exception: `PrivacyPage.tsx` and `TermsPage.tsx` hold both languages inline. Changing a policy
  statement there is legal-facing — see `strava-compliance`.
- API error messages are English; if one is shown to users, map it to a translated string.

## RTL

- `<html dir>` follows the language. Use logical CSS (`margin-inline-start`, `padding-inline`,
  `inset-inline-end`, `text-align: start`), not left/right.
- Directional glyphs live in the dict (`common.back` is "← Back" / "→ חזרה"); don't hard-code arrows.
- Check layouts in both directions — icons, progress bars and charts (`DonutChart`) included.

## Dates

- Purchase/replacement dates are months. Build them as strings:
  `` `${year}-${String(monthIndex + 1).padStart(2, "0")}-01` `` — **never** `toISOString()` on a
  local `Date` (east of UTC it yields the previous day; that bug left last-of-month dates in the DB).
- Display stored dates with `monthLabel()`-style parsing that treats a last-of-month date as the
  following month, matching the API's `monthStart`.
- Month/year pickers use `bikeOptions.ts` (`monthIndexesFor`, `keepMonthIfValid`): no future
  months, and component dates not before the bike's purchase month. The API enforces the same
  rules — keep client and server limits aligned.

## Data & routing

- Query keys in use: `["me"]`, `["bikes"]`, `["components", bikeId]`, `["strava-summary"]`,
  `["strava-gear"]` — invalidate the affected ones after mutations (`["components"]` matches every
  bike's). Reuse these keys rather than inventing parallel ones for the same data. `HomeRedirect` routes to `/setup` (no bikes), `/processing` (not yet
  synced) or `/dashboard`; keep that flow working for a brand-new user and for a returning
  inactive user whose totals were purged.
- Protected pages are wrapped in `<RequireAuth>`; unknown paths hit `NotFoundPage`.

## Strava branding

Every page renders inside `<Layout>` (only the transient `CallbackPage` doesn't), which carries
the "Powered by Strava" attribution — new pages must use it too. Keep the official "Connect with
Strava" button image unmodified, and links reading "View on Strava" in `#FC5200`.

## Verify

1. `bash .claude/skills/verify/scripts/check.sh` (types + i18n parity), `--full` for a `vite build`.
2. Run it: `docker compose up -d` → http://localhost:5174 (the `dev-stack` skill). Look at the
   changed screen **in Hebrew and English**, at a phone width (~375px) and desktop, and check the
   browser console for errors. Say explicitly if you couldn't view it.
