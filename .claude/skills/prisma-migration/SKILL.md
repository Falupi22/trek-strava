---
name: prisma-migration
description: Change the CTC Bike Health database schema safely — edit apps/api/prisma/schema.prisma, generate a numbered migration against the dev Docker Postgres, keep it deploy-safe for Railway's pre-deploy `prisma migrate deploy` (old API version still running), and wire new Strava-derived tables into cascade-delete and the retention purge. Use for any new model, column, index, rename, drop or data backfill.
---

# Schema changes & migrations

Production runs on Railway: pushing to `master` deploys, the **pre-deploy command runs
`npx prisma migrate deploy`**, then the new API replaces the old one. During that rollover
the **previous API version keeps serving against the already-migrated database**. Every
migration must therefore be safe for the *old* code too.

## Workflow

```bash
docker compose up -d db                       # dev Postgres on localhost:5432
cd apps/api
export DATABASE_URL=postgresql://bikehealth:bikehealth@localhost:5432/bikehealth

# 1. Edit prisma/schema.prisma, then generate SQL WITHOUT applying it:
npx prisma migrate dev --create-only --name <snake_case_what>
# 2. Rename the folder to the next number in sequence (existing: 0001, 0004, 0005, 0006):
#    prisma/migrations/0007_<snake_case_what>/migration.sql
# 3. Read and edit the SQL (backfills, defaults, data moves). Then apply:
npx prisma migrate dev                        # applies + regenerates the client
# 4. Rebuild the containers that bake the client in:
cd ../.. && docker compose up -d --build migrate api
```

`migrate dev` may offer to **reset** the dev database if it detects drift — that wipes local
data; say no unless the user agrees. Never point these commands at a non-local DATABASE_URL.

## Rules

1. **Never edit, rename or delete a committed migration.** Add a new one. (`verify` fails on this.)
2. **Expand → contract across two releases.** Additive changes (new table, nullable column,
   column with a default, new index) ship in one migration. Renames/drops/type changes are
   split: release N adds the new thing and stops using the old; release N+1 drops it. Precedent:
   `GearSummary` is marked LEGACY in the schema, emptied by 0006, "kept for one release so the
   previous API version keeps working during a deploy's rollover".
3. **New `NOT NULL` column on an existing table needs a `DEFAULT`** or a backfill in the same
   SQL, or deploy fails on non-empty prod tables.
4. **Data migrations go in the SQL**, deterministic and idempotent-ish (e.g. 0006 empties the
   legacy table). If totals must be rebuilt from Strava, don't fetch in SQL — null out the
   marker the app uses to trigger a rebuild (`strava_summaries.history_from` → next sync
   rebuilds; `GET /api/bikes` kicks one off when `needsRebuild`).
5. **Every user-owned table needs `onDelete: Cascade` to `User`.** `/auth/disconnect` and the
   Strava deauth webhook delete only the `users` row; the cascade is what fulfils "all data
   deleted within 48 hours".
6. **Anything derived from Strava must be aggregated, not per-activity**, and must be purged
   by `purgeStaleData()` in `apps/api/src/worker.ts` alongside `StravaSummary` (7-day cache
   limit). Add it to that transaction and update the privacy page if what's stored changes —
   see the `strava-compliance` skill.
7. **Keep the `@map`/`@@map` snake_case convention** (`userId → user_id`, model → plural table).
8. Prisma `BigInt` (e.g. `stravaAthleteId`) doesn't JSON-serialise — convert with `.toString()`
   in responses.
9. Keep `binaryTargets = ["native", "linux-musl-openssl-3.0.x"]` — the Docker images are Alpine.

## Verify

```bash
bash .claude/skills/verify/scripts/check.sh --full     # incl. migrations-vs-schema drift
npx tsx .claude/skills/smoke-test/scripts/smoke.mts    # after `docker compose up -d --build migrate api`
```

Also apply the migration to a database holding the **previous** schema with data (your
existing dev DB usually is one) and confirm the old code paths still read/write — that's the
rollover case. State in the commit message whether a follow-up "contract" migration is owed.
