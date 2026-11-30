# CTC Bike Health

Strava-connected bike component wear tracker. npm workspaces monorepo:
`apps/api` (Fastify + Prisma/Postgres), `apps/web` (React 19 + Vite, Hebrew-first i18n),
`packages/shared` (types + wear formula, imported by both apps from its built `dist/`).
See README.md for endpoints, schema and env vars.

## Always

- **Verify every code change before calling it done:**
  `bash .claude/skills/verify/scripts/check.sh` (add `--full` for schema, dependency,
  Docker or build-config changes). There is no test framework; this is the test suite.
  For route/auth/DB changes also run the `smoke-test` skill; for web routing, redirects,
  auth handling or language/storage changes run the `e2e-test` skill (`npm run test:e2e`).
  Report SKIPs and anything you couldn't exercise.
- **Pushing to `master` deploys to production** (Railway). Never push unless asked; run the
  `release-check` skill first.
- After editing `packages/shared`, rebuild it (`npm run build --workspace=packages/shared`)
  before type-checking the apps.

## Hard rules

- API runs as **one replica** with in-process cron jobs, in-memory rate limits and a per-user
  sync queue. Don't add a worker service or anything that assumes more than one process.
- **No per-activity Strava data is stored**, only aggregates. Strava-derived data is purged
  after 7 days unrefreshed and cascade-deleted with the user. Policy text in `PrivacyPage.tsx`
  (Hebrew and English) must match `apps/api/src/retention.ts`.
- Strava's rate limit (100 req / 15 min) is **shared by all users**. Every call goes through
  `rateLimitedFetch`; avoid new calls on hot paths.
- Every query is scoped by the session's `userId`; a resource the user doesn't own returns 404.
- Never edit a committed migration; add a new one that's safe for the previous API version.
- Month dates are built as `YYYY-MM-01` strings, never `toISOString()` on a local `Date`.
- Every UI string goes in both `apps/web/src/i18n/en.ts` and `he.ts` (Hebrew is the default, RTL).
  Exception: `PrivacyPage.tsx` and `TermsPage.tsx` hold both languages inline.

## Skills (`.claude/skills/`)

| Skill | Use for |
|---|---|
| `verify` | Checking any change (types, schema, invariants, hygiene) |
| `smoke-test` | End-to-end API test against the local Docker stack |
| `e2e-test` | Browser tests (5 browsers): cookies, redirects, Back button, localStorage |
| `release-check` | Go/no-go before pushing to `master` |
| `prisma-migration` | Any schema change or data migration |
| `strava-compliance` | Changes to Strava data, sync, OAuth, retention, deletion, branding |
| `ride-sync` | Sync, webhooks, per-bike attribution, wear formula |
| `api-endpoint` | Adding or changing routes and their web client |
| `web-ui` | Pages, components, copy, RTL, date pickers |
| `dev-stack` | Running, logs, database access, local troubleshooting |

## Environment

Windows; use Git Bash syntax in the Bash tool. Don't wrap `npx` in `timeout` (the pipe can
hang). If Docker Desktop isn't running, `docker` commands hang instead of failing.
A Postgres installed on Windows also listens on port 5432, so `localhost:5432` may not be the
Docker db. Publish the Docker db on 5433 and pass `DB_PORT=5433` to `smoke.mts` and
`check.sh` (see the `smoke-test` skill).
