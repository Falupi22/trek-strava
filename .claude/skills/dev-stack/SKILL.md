---
name: dev-stack
description: Run, restart, inspect and debug the CTC Bike Health local development stack (docker compose — Postgres, Redis, one-shot migrate job, Fastify API with in-process cron, Vite web) on Windows. Use when asked to start/run/launch the app, view it in a browser, read logs, open the database, fix "changes not showing up", or reset local state.
---

# Local dev stack

| Service | URL / port | Notes |
|---|---|---|
| web (Vite) | http://localhost:5174 | proxies `/api/` and `/auth` to the api |
| api (Fastify, `tsx watch`) | http://localhost:3000, `GET /health` | also runs the cron jobs in-process |
| db (Postgres 16) | localhost:5432, user/pass/db `bikehealth` | volume `postgres_data` |
| redis | localhost:6379 | running but not used by the code |
| migrate | — | runs `prisma migrate deploy`, exits 0 |

## Start / stop

```bash
cp .env.example .env    # first time only; fill Strava creds + keys (below)
docker compose up -d --build     # --build after Dockerfile/package.json/schema changes
docker compose ps
docker compose logs -f api       # or web / migrate
docker compose down              # keep data;  `down -v` WIPES the database — ask first
```

The root `npm run dev` script references a missing `docker-compose.dev.yml`; use
`docker compose up` directly.

If Docker Desktop isn't running, `docker …` **hangs** instead of failing. Start Docker Desktop
and wait for `docker info` to succeed.

Generate the 64-hex keys for `.env` (`ENCRYPTION_KEY`, `SESSION_SECRET`):

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Changing `ENCRYPTION_KEY` makes stored Strava tokens undecryptable (users must reconnect);
changing `SESSION_SECRET` logs everyone out.

## Hot reload

`apps/api/src`, `apps/web/src`, `apps/web/public`, `vite.config.ts` and `packages/shared/src` are
bind-mounted; `CHOKIDAR_USEPOLLING=true` makes watchers notice edits on Windows. Not mounted
(→ `docker compose up -d --build <svc>`): `package.json`, `prisma/schema.prisma`, migrations,
Dockerfiles, tsconfig. `packages/shared` is compiled when a container starts, so after editing
shared run `docker compose restart api web`.

## Logging in locally

Real login needs a Strava API app whose callback is `http://localhost:5174/auth/strava/callback`
(set `STRAVA_REDIRECT_URI` and `CORS_ORIGIN=http://localhost:5174` in `.env`). Real logins and
syncs spend the app's shared Strava budget (100 req / 15 min) — don't loop them. To exercise
the API without Strava, use the `smoke-test` skill (seeded users + minted cookies).

Webhooks can't reach localhost; test the handler by POSTing a sample event to
`/api/strava/webhook/$STRAVA_WEBHOOK_SECRET` — note `create`/`update` events fetch from Strava.

## Database

```bash
docker compose exec db psql -U bikehealth          # \dt, select ...
cd apps/api && DATABASE_URL=postgresql://bikehealth:bikehealth@localhost:5432/bikehealth npx prisma studio
```

## Common problems

- **Edits not showing** → service not mounted for that file (see above), or a shared change
  needs a restart.
- **api exits on boot** → `docker compose logs migrate api`; usually a failed migration or
  missing env var.
- **Prisma "table does not exist"** → `docker compose up -d --build migrate api`.
- **Port in use** (5432/3000/5174) → a local Postgres or old container; `docker ps -a`.
- **Cron jobs** run at 02:00 (purge) and 03:00 (sync) server time. To run one now, call
  `purgeStaleData()` / `syncAllUsers()` from a `tsx` script — don't add a second worker process.
