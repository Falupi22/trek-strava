---
name: release-check
description: Pre-push gate for CTC Bike Health — pushing to master auto-deploys to Railway (pre-deploy `prisma migrate deploy`, single API replica, nginx web). Runs full verification, production Docker builds, migration rollover safety, lockfile and env-var checks, and produces a go/no-go report. Use before any push or merge to master, or when asked "is this ready to ship/deploy?".
---

# Release check (before pushing to `master`)

**Pushing to `master` deploys to production.** Do not push as part of this skill — produce the
report, and push only if the user explicitly asks.

## 1. What's shipping

```bash
git fetch origin && git status
git log --oneline origin/master..HEAD
git diff --stat origin/master...HEAD
```

Uncommitted or untracked files that belong to the change → stop and ask.

## 2. Full verification

```bash
docker compose up -d db
bash .claude/skills/verify/scripts/check.sh --full
```

All PASS. A SKIP on migration drift is **not** acceptable when the release includes schema
changes.

## 3. Production images build

The Railway services build from these Dockerfiles with `npm ci`:

```bash
docker build -f apps/api/Dockerfile -t bikehealth-api:check .
docker build -f apps/web/Dockerfile -t bikehealth-web:check .
```

Failures here that `npm run build` didn't show are usually lockfile drift or a dependency
missing from the workspace's own `package.json` (the images install only `packages/shared` +
that app).

## 4. Behaviour

```bash
docker compose up -d --build
npx tsx .claude/skills/smoke-test/scripts/smoke.mts
```

Plus a look at any changed screens in Hebrew and English (`web-ui` skill).

## 5. Deploy-specific risks

- **Migrations** (`git diff origin/master...HEAD -- apps/api/prisma`): additive-only, or the
  expand/contract rule from `prisma-migration` is followed — the old API runs against the new
  schema during rollover. If `migrate deploy` fails, Railway keeps the old version: that's
  safe, but the release is blocked until fixed forward.
- **New env vars**: grep the diff for `process.env.` — each new one must be in `.env.example`
  and the README table, and the user must set it in Railway **before** the push. List them.
- **Single replica**: nothing added that assumes or creates a second API/worker process.
- **Strava budget**: no new calls on hot paths (login, page loads) — see `strava-compliance`.
- **Policy-facing changes** (data stored, retention, scopes, deletion) → run `strava-compliance`
  and confirm the privacy page in both languages matches.
- **Secrets**: `.env` untracked; no keys/tokens in the diff (`git diff origin/master...HEAD | grep -iE "secret|token|key" `
  and read the hits).

## 6. Report

```
Release check — <branch> → master (<n> commits)
Verification:   PASS / FAIL (summary block)
Docker builds:  api ✅/❌  web ✅/❌
Smoke test:     <passed>/<total>
UI checked:     <screens, languages> / not checked (why)
Migrations:     none | additive | expand (contract owed) | ⚠ breaking
New env vars:   none | NAME (must be set in Railway first)
Compliance:     n/a | reviewed ✅ | ⚠ <item>
Verdict:        GO / NO-GO — <reason>
```

Clean up the check images afterwards: `docker rmi bikehealth-api:check bikehealth-web:check`.
