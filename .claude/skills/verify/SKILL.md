---
name: verify
description: Verify a change to CTC Bike Health before calling it done — type-checks all three workspaces, validates the Prisma schema, runs offline invariant checks (wear formula, month bucketing, per-bike ride attribution, token encryption, sessions, i18n parity, privacy-policy ↔ retention constants) and repo-hygiene checks (immutable migrations, lockfile, .env). Use after ANY code change in apps/api, apps/web or packages/shared, before committing, and whenever asked to "check", "test", "verify" or "make sure it works". There is no unit-test framework in this repo; this skill is the test suite.
---

# Verify a change

This repo has **no test framework, linter or CI**. Type-checking plus the scripted
checks below are the safety net, so run them — don't just eyeball the diff.

## 1. Run the checker

From the repo root (Git Bash / the Bash tool):

```bash
bash .claude/skills/verify/scripts/check.sh          # static, ~1 min, no Docker needed
bash .claude/skills/verify/scripts/check.sh --full   # + `npm run build` + migration drift vs a shadow DB
```

Use `--full` when the change touches the Prisma schema/migrations, Dockerfiles,
Vite/tsconfig, dependencies, or before a push to `master` (pushing deploys — see
the `release-check` skill). Drift checking needs the dev db container
(`docker compose up -d db`); without it that check reports SKIP, which is not a pass.

| Check | Catches |
|---|---|
| build `packages/shared` | Must run first — api and web import its `dist/`. A stale `dist/` makes the apps type-check against old code. |
| typecheck `apps/api`, `apps/web` | `tsc --noEmit`. `he.ts` is typed `Dict = typeof en`, so a missing/extra Hebrew key fails here. |
| `prisma validate` | Schema syntax/relations. |
| invariants | See below. |
| committed migrations untouched | Edits to an applied migration (Railway's `migrate deploy` would diverge). |
| schema change has a migration | `schema.prisma` edited without a new `migrations/000N_*` folder. |
| lockfile in step | `package.json` changed without `package-lock.json` (Dockerfiles use `npm ci` → deploy breaks). |
| `.env` not tracked | Secrets in git. |

**Don't wrap `npx …` in `timeout` under Git Bash on Windows** — the pipe can stay open
and the command looks hung. If output vanishes, redirect to a file and `cat` it.

## 2. What the invariants script asserts

[scripts/invariants.mts](scripts/invariants.mts) imports the real modules (no DB:
Prisma delegates are stubbed in-process) and checks rules the product depends on:

- **Wear formula** (`packages/shared/src/wearFormula.ts`): 6 component types with the
  README's wear factors; health clamped 0–100; unused factors have no effect; more
  riding/age never raises health; thresholds ≥70 Good / ≥40 Fair / else Replace.
- **Month bucketing**: `monthStart` reads a last-day-of-month date as the *next* month
  (legacy timezone bug in stored dates — must keep working); `activityMonth` uses
  `start_date_local`; `bikeStart` is UTC 1st-of-month.
- **Ride attribution** (`loadRideStats`): linked bike = its gear only, from purchase
  month; unlinked bike = every unclaimed ride incl. `"none"`; **no ride counted for two
  bikes**; pre-purchase rides reported but not counted; component counts from the later
  of its date and bike purchase; legacy `historyFrom = null` → `needsRebuild`.
- **Security**: AES-256-GCM round-trip, fresh IV, tamper rejected; JWT tamper rejected.
- **Policy ↔ code**: `PrivacyPage.tsx` states `SUMMARY_MAX_AGE_DAYS` and
  `INACTIVE_AFTER_DAYS` from `retention.ts`; cache age ≤ 7 days (Strava limit).
- **i18n**: both dictionaries name every component type and health label, 12 months,
  correct `dir`/`locale`, no empty strings.

When a check fails, decide which side is wrong. If the rule changed **on purpose**, update
the assertion *and* the user-facing text that describes it (README table, privacy page in
both languages) in the same change. Never weaken a check just to get green.

**Extend the script** when you add a rule worth protecting (new component type, new
attribution rule, new retention constant). Keep it offline and deterministic: derive
dates from `new Date()` only where the code does, stub Prisma like the existing
`stub()` helper, and give each `check()` a name that states the rule.

## 3. Behavioural checks the script can't do

Static checks don't prove the running app works. Also run, as relevant:

- **API routes, auth, validation, ownership, disconnect** → `smoke-test` skill
  (needs the Docker stack; seeds throwaway users, no Strava calls).
- **UI changes** → start the stack (`dev-stack` skill) and look at the page at
  http://localhost:5174 in **both Hebrew (RTL, default) and English**.
- **Sync/webhook logic** → there's no offline harness for the Strava fetch paths;
  reason through the `ride-sync` skill's invariants explicitly and say what you
  couldn't exercise.

## 4. Report honestly

Paste the summary block from `check.sh`. State every SKIP and why, say which
behavioural checks you ran and which you didn't, and never say "verified" for
something only type-checked.
