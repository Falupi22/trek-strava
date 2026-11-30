---
name: ride-sync
description: Work on CTC Bike Health's ride-totals pipeline — Strava activity sync (apps/api/src/sync.ts), webhook handling, per-bike/per-month attribution (bikeStats.ts), component wear (packages/shared/src/wearFormula.ts) and the rebuild triggers in routes/bikes.ts. Use when changing how rides are fetched, aggregated, attributed to bikes or components, or turned into health %, or when debugging wrong/double-counted/zero totals.
---

# Ride sync, attribution & wear

We store **no per-activity rows** — only sums. So the only way to correct a total is a full
rebuild from Strava. Most bugs here are double-counting, half-applied writes, or the rebuild
trigger in one place disagreeing with another.

## Data flow

```
Strava ──fetchActivitiesSince / fetchActivity──▶ totalsOf(a) ──aggregate──▶
   StravaSummary (overall)  +  GearMonthSummary (gearId|"none", month-start UTC)
                                     │
             loadRideStats(userId, bikes)  (bikeStats.ts)
                                     │  per bike: totals, beforePurchase, since(date)
             componentHealth → calcWear(meta, purchaseDate, counted)  (shared)
```

Write paths (all in `sync.ts`, all wrapped in the per-user `exclusive()` queue):
- `syncUser` — incremental since `lastSyncedAt`, **or** a full `_recomputeUser` when
  `!lastSyncedAt || !historyFrom || floor < historyFrom`. Concurrent requests join the
  queued-but-not-started sync (`pendingSync`).
- `syncActivityById` — webhook `create`: increments one activity.
- `recomputeUser` — webhook `update`/`delete`, and history-floor moves: delete + recreate
  all monthly rows and overwrite the summary, in one transaction.

## Invariants — keep all of them

1. **One serial queue per user.** Every write to a user's totals goes through `exclusive()`.
   A new write path that skips it can interleave with a rebuild and corrupt totals.
2. **One definition of an activity's contribution:** `totalsOf()`. Descent ≈ elevation gain
   (Strava list responses lack elevation loss). Change it there or nowhere.
3. **Only `Ride` and `VirtualRide`** count (filters in `strava.ts`).
4. **Never write partial data.** Fetches throw `StravaApiError` on any non-OK page; totals are
   written only after a complete fetch, inside `prisma.$transaction`. Never catch-and-continue
   into a write.
5. **Overall and monthly stay consistent:** the same activities go into `StravaSummary` and
   `GearMonthSummary` in the same transaction.
6. **Month = rider's local calendar** (`activityMonth` uses `start_date_local`), stored as the
   1st at UTC midnight. Purchase/replacement dates are also 1st-of-month.
7. **Legacy dates:** an old client stored last-day-of-previous-month. `monthStart()` (API) and
   `monthLabel()` (DashboardPage) both read a last-of-month date as the next month. Keep both
   in agreement. New code must build dates as `` `${y}-${mm}-01` `` strings, **never**
   `toISOString()` on a local `Date`.
8. **Attribution:** a linked bike gets only its `stravaGearId` rows; an unlinked bike gets every
   row not claimed by a linked bike (incl. `"none"`). A gear may back only one bike
   (`gearTaken` + `@@unique([userId, stravaGearId])`) — otherwise rides count twice.
9. **Counting window:** bike = from purchase month; component = from the later of its own month
   and the bike's. Rides on a linked gear before purchase go to `beforePurchase`, never to wear.
10. **History floor** = Jan 1 of the earliest bike's purchase year. `needsHistory()` in
    `routes/bikes.ts` deliberately mirrors the rebuild condition in `_syncUser` — change both
    together. Editing a bike's purchase year triggers `syncUser` too.
11. **Single API replica** with in-process cron (`startWorker`, 2 AM purge, 3 AM sync). A
    second process would run every job twice.
12. **Strava budget:** background fetches wait for a slot (`BACKGROUND_WAIT_MS`); interactive
    ones fail fast. Prefer "rebuild later" over "fetch now".

## Wear formula

`calcWear` in `packages/shared` is used by the API (health %) and the web (colours/labels via
`getHealthColor`, `COMPONENT_META`). After editing shared: `npm run build --workspace=packages/shared`
(the dev containers rebuild it on start; restart `api`/`web` if they don't pick it up). Any
change to factors, thresholds or component list must also update the README table, both i18n
dictionaries (`components`, `health`) and the `verify` invariants.

## Verify

- `bash .claude/skills/verify/scripts/check.sh` — covers bucketing, attribution and the
  formula offline. Add a `check()` for any new rule.
- `smoke-test` skill — attribution and wear through the real API and DB.
- Strava fetch/webhook paths have **no offline harness**. When changing them, walk through
  these scenarios explicitly in your reply: first sync; incremental sync; webhook create while
  a rebuild is queued; activity edited to a different bike; activity deleted; Strava 5xx on page
  2; token expired mid-sync; user adds a bike with an earlier purchase year. If you test against
  real Strava, it spends the shared budget — ask first.

## Debugging wrong totals

```bash
docker compose logs --tail=200 api | grep "\[sync\]"
docker compose exec db psql -U bikehealth -c \
  "select gear_id, month, total_km, activity_count from gear_month_summaries where user_id='<id>' order by month"
docker compose exec db psql -U bikehealth -c \
  "select total_km, activity_count, last_synced_at, history_from from strava_summaries where user_id='<id>'"
```

`history_from` NULL → the next `GET /api/bikes` triggers a rebuild. Sum of per-gear rows ≠
summary → a write path broke invariant 5.
