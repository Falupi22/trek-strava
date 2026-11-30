---
name: strava-compliance
description: Review a CTC Bike Health change against the Strava API Agreement and the app's own privacy policy — data minimisation (aggregates only, no raw activities), 7-day cache purge, 30-day inactivity retention, deletion on disconnect/deauthorization, OAuth scopes, the shared Strava rate budget, token encryption, webhook authentication and "Powered by Strava" attribution. Use whenever a change touches Strava data, the Strava client, sync, webhooks, OAuth, retention/worker jobs, stored user data, PrivacyPage/TermsPage, or Strava branding.
---

# Strava & privacy compliance review

The app was submitted to Strava for API approval; breaking these rules risks the app's API
access and contradicts what users were promised. Review every relevant change against this
list and cite file:line for each point you checked.

## Data

- [ ] **No individual activities stored.** Only aggregates: `StravaSummary` (all-time) and
      `GearMonthSummary` (per gear per month). No activity ids, polylines, timestamps, titles.
      Logging an activity id transiently is fine; persisting it is not.
- [ ] **New Strava-derived data is purged** by `purgeStaleData()` in `apps/api/src/worker.ts`
      when the summary is >`SUMMARY_MAX_AGE_DAYS` (7) old, and cascade-deletes with `User`.
- [ ] **Retention constants match the policy.** `apps/api/src/retention.ts`
      (`INACTIVE_AFTER_DAYS = 30`, `SUMMARY_MAX_AGE_DAYS = 7`) ↔ `PrivacyPage.tsx` — **both the
      Hebrew and English sections**, which are inline in that file, not in the i18n dicts.
      `verify` checks the English numbers only; read the Hebrew text yourself.
- [ ] **Inactive users are not synced** (`syncCandidates`) and their webhook events are
      ignored (`isActiveUser` in `routes/strava.ts`). Returning users are rebuilt in
      `requireAuth`.
- [ ] **Data shown only to its owner.** Every query is scoped by `session.userId`
      (see `api-endpoint` skill). No admin/aggregate views across users.

## Deletion

- [ ] `/auth/disconnect` revokes the token (best-effort) then deletes the user row; cascades
      remove everything else. Still true after your change?
- [ ] Deauth webhook: athlete `update` with `updates.authorized === "false"` → delete only after
      `stravaAccessRevoked()` confirms (a spoofed event must not wipe a live account).
- [ ] Activity `delete`/`update` webhooks trigger `recomputeUser` (full rebuild) — there are no
      per-activity rows to subtract.
- [ ] Promised timeline: "within 48 hours" (en.ts `disconnect` text, PrivacyPage). Don't
      introduce async deletion that could exceed it.

## Access & budget

- [ ] **Scopes** stay `activity:read_all,profile:read_all` (`routes/auth.ts`). The callback
      rejects grants missing `activity:read_all` *before* exchanging the code. Adding a scope
      needs a privacy-policy update and the `?reconnect=1` flow for existing users.
- [ ] **Every Strava call goes through `rateLimitedFetch`** in `apps/api/src/strava.ts`:
      background paths pass `BACKGROUND_WAIT_MS`, interactive paths use the default 0 (fail
      fast). Budget is **100 requests / 15 min and 1,000/day for the whole app**, not per user.
- [ ] **New endpoints that cause Strava calls** get `userRateLimit(name, max, windowMs)`
      after `requireAuth` (precedents: `sync` 3/15 min, `gear` 10/15 min).
- [ ] Don't add avoidable fetches — e.g. bike creation syncs only when `needsHistory()` says
      the stored history doesn't cover it.
- [ ] API stays **single replica** — the in-memory rate limiter, per-user sync queue and
      in-process cron all assume it.

## Security

- [ ] Tokens stored only via `encrypt()` (AES-256-GCM); never logged, never sent to the client.
- [ ] Session only in the httpOnly cookie (never in URLs/redirect params).
- [ ] Webhook routes authenticate by `STRAVA_WEBHOOK_SECRET` path segment with
      `timingSafeEqual`, and return **404** (not 401/403) on a wrong secret.

## Branding (web)

- [ ] "Powered by Strava" (`StravaAttribution`, `public/api_logo_pwrdBy_strava_horiz_orange.png`)
      visible on every page via `Layout`; official "Connect with Strava" button image unmodified.
- [ ] Links back to Strava read "View on Strava" and use Strava orange `#FC5200`.
- [ ] Don't imply Strava endorsement; Garmin attribution note (`common.garminNote`) stays where
      device data is shown.

## Output

List each item as ✅ / ⚠️ / ❌ / n/a with evidence. Anything ❌ blocks the change. If the policy
text must change, draft the new wording for **both languages** and flag it for the user to
approve — that's a legal-facing change, not a code detail.
