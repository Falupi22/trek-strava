---
name: smoke-test
description: End-to-end smoke test of the running CTC Bike Health API on the local Docker stack — auth/session cookies, bike & component validation (400 not 500), per-bike ride attribution and wear numbers, cross-user isolation (404 on others' data), default-bike handoff, webhook secret, and disconnect deleting every row. Use after changing any route, middleware, auth, Prisma schema/migration, bikeStats or wear logic, or when asked to prove the API "actually works". Seeds throwaway users; never calls Strava; local DB only.
---

# Smoke-test the live API

[scripts/smoke.mts](scripts/smoke.mts) seeds two throwaway users straight into the dev
Postgres (with a ride summary that already covers their history, so **no Strava sync is
triggered**), mints real session JWTs with the stack's `SESSION_SECRET` from `.env`, and
drives the HTTP API like the web app does. It deletes everything it created at the end,
pass or fail, and refuses to run against a non-local `DATABASE_URL` or `API_URL`.

## Run it

```bash
# 1. Stack up (first time or after Dockerfile/package changes: --build)
docker compose up -d --build
docker compose ps                       # migrate should be "exited (0)", api/db running
curl -s localhost:3000/health           # {"status":"ok"}

# 2. Smoke test (from repo root, on the host)
npx tsx .claude/skills/smoke-test/scripts/smoke.mts
```

If Docker Desktop isn't running, `docker` commands hang rather than error — start it first.
The API container hot-reloads `apps/api/src` (polling), but **schema/migration changes need
`docker compose up -d --build migrate api`** so the new client and tables exist.

Overrides: `API_URL` (default `http://localhost:3000`), `DATABASE_URL` (default the compose
db at `localhost:5432`). Hitting `http://localhost:5174` instead also exercises the Vite proxy.

## What it covers

| Area | Asserted |
|---|---|
| Auth | browser page visit without a session → 302 to the landing page; app `fetch()` without a session → 401 JSON; forged JWT → 401; `/auth/me` returns athlete id as **string** (BigInt) |
| Validation | empty brand, future year, month 13, malformed component date, bad gear id → **400** |
| Bikes | first bike becomes default; same Strava gear twice → 409; 6 components seeded |
| Attribution | linked bike = its gear from purchase month; pre-purchase rides in `beforePurchase`; unlinked bike = `"none"` rides; replaced component counts from its own month |
| Wear | every component's `healthPercent` equals `calcWear` from `@bikehealth/shared` |
| Isolation | user B gets **404** reading/editing/defaulting/deleting A's bike or component |
| Browser 404 | page visit to an unknown URL → 302 to `/` signed out, `/dashboard` signed in; another user's bike → `/dashboard`; forged session counts as signed out; app `fetch()` still gets 404 JSON |
| Default | exactly one default; deleting the default hands it to the oldest bike |
| Webhook | wrong secret path → 404 on GET and POST |
| Disconnect | user, bikes, components, summary, monthly totals, token all gone; old cookie → 401 |

## When it fails

- **`Authentication failed … for bikehealth` at localhost** → on this machine a Postgres
  installed on Windows (`postgres.exe` service) also listens on 5432 and answers first. Don't
  stop it; publish the Docker db on 5433 too and point the scripts there:
  ```bash
  printf 'services:\n  db:\n    ports:\n      - "5433:5432"\n' > "$TEMP/db-5433.yml"
  docker compose -f docker-compose.yml -f "$TEMP/db-5433.yml" up -d db
  DB_PORT=5433 npx tsx .claude/skills/smoke-test/scripts/smoke.mts
  DB_PORT=5433 bash .claude/skills/verify/scripts/check.sh --full
  ```
- `ECONNREFUSED` / `Can't reach database` → stack not up, or db port 5432 taken.
- 401 everywhere → `.env` `SESSION_SECRET` differs from what the api container loaded
  (`docker compose up -d api` after editing `.env`).
- A real assertion failure is a regression until proven otherwise. Read the api logs
  (`docker compose logs --tail=100 api`) before touching the test.

## Extending

Add a `step()` for each new route or rule: assert status codes **and** the body shape the
web client in `apps/web/src/api/` relies on. Keep within the per-user rate limits
(`bike-create` is 10/hour per user — the script uses 8; seed another user if you need more).
Never add steps that hit Strava (`/api/strava/sync`, `/api/strava/gear`, webhook `create`
events) — those spend the app's shared 100-requests/15-min Strava budget.
