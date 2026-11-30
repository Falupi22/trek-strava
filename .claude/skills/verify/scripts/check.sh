#!/usr/bin/env bash
# One-shot verification for CTC Bike Health. Run from anywhere in the repo:
#
#   bash .claude/skills/verify/scripts/check.sh          # static checks (~1 min)
#   bash .claude/skills/verify/scripts/check.sh --full   # + production builds + migration drift (needs Docker DB)
#
# Prints a PASS/FAIL/SKIP line per check and exits non-zero if any check FAILED.
# Logs for each check go to $LOG_DIR (printed at the end).
#
# Don't wrap `npx` in `timeout` under Git Bash on Windows: the pipe can stay
# open after the child exits and the command looks hung.

set -u
cd "$(git rev-parse --show-toplevel)" || exit 2

FULL=0
[ "${1:-}" = "--full" ] && FULL=1

LOG_DIR="${LOG_DIR:-${TMPDIR:-${TEMP:-/tmp}}/bikehealth-verify}"
mkdir -p "$LOG_DIR"
declare -a SUMMARY=()
FAILED=0

run() {
  local name="$1"; shift
  local log="$LOG_DIR/$(echo "$name" | tr ' /' '__').log"
  printf '%-44s' "$name"
  if "$@" >"$log" 2>&1; then
    echo "PASS"; SUMMARY+=("PASS  $name")
  else
    echo "FAIL  (log: $log)"; SUMMARY+=("FAIL  $name"); FAILED=1
    sed -n '1,40p' "$log" | sed 's/^/      | /'
  fi
}
skip() { printf '%-44s%s\n' "$1" "SKIP  ($2)"; SUMMARY+=("SKIP  $1 — $2"); }

# ── 1. Types ──────────────────────────────────────────────────────────
# shared must be built first: api and web import its dist/ output.
run "build packages/shared"        npm run build --workspace=packages/shared
run "typecheck apps/api"           bash -c 'cd apps/api && npx tsc --noEmit -p .'
run "typecheck apps/web"           bash -c 'cd apps/web && npx tsc --noEmit -p .'

# ── 2. Prisma schema ──────────────────────────────────────────────────
run "prisma validate"              bash -c 'cd apps/api && DATABASE_URL="${DATABASE_URL:-postgresql://x:x@localhost:5432/x}" npx prisma validate'

# ── 3. Domain invariants (offline) ────────────────────────────────────
run "invariants (wear/sync/i18n/policy)" npx tsx .claude/skills/verify/scripts/invariants.mts

# ── 4. Repo hygiene ───────────────────────────────────────────────────
# Applied migrations are immutable: Railway runs `prisma migrate deploy`, which
# refuses (or silently diverges) when a migration that already ran changes.
check_migrations_immutable() {
  local changed
  changed=$(git diff --name-only --diff-filter=MDR HEAD -- apps/api/prisma/migrations; \
            git diff --name-only --diff-filter=MDR --cached HEAD -- apps/api/prisma/migrations)
  if [ -n "$changed" ]; then
    echo "Committed migrations were modified/deleted/renamed (add a NEW migration instead):"
    echo "$changed" | sort -u
    return 1
  fi
}
run "committed migrations untouched"  check_migrations_immutable

# schema.prisma changed → there must be a new migration folder alongside it.
check_schema_has_migration() {
  if git diff --quiet HEAD -- apps/api/prisma/schema.prisma; then return 0; fi
  local new
  new=$(git status --porcelain -- apps/api/prisma/migrations | grep -E '^(\?\?|A )' || true)
  if [ -z "$new" ]; then
    echo "apps/api/prisma/schema.prisma changed but no new migration under apps/api/prisma/migrations/."
    echo "Create one: see .claude/skills/prisma-migration/SKILL.md"
    return 1
  fi
}
run "schema change has a migration"   check_schema_has_migration

# Dockerfiles use `npm ci`: a package.json change without the lockfile breaks the deploy.
check_lockfile() {
  local manifests
  manifests=$(git diff --name-only HEAD -- package.json 'apps/*/package.json' 'packages/*/package.json')
  [ -z "$manifests" ] && return 0
  if git diff --quiet HEAD -- package-lock.json; then
    echo "package.json changed but package-lock.json did not:"; echo "$manifests"
    echo "Run: npm install   (from the repo root) and commit package-lock.json"
    return 1
  fi
}
run "lockfile in step with manifests" check_lockfile

# Never commit secrets: .env must stay untracked.
run ".env not tracked"                bash -c '! git ls-files --error-unmatch .env >/dev/null 2>&1'

# ── 5. Full mode: production builds + migration drift ─────────────────
if [ "$FULL" = 1 ]; then
  run "production build (all workspaces)" npm run build

  # Migration drift needs a throwaway shadow database: use the dev compose db.
  # Prisma WIPES the shadow database. Never set SHADOW_DATABASE_URL to a real one.
  if timeout 15 docker compose ps --status running -q db 2>/dev/null | grep -q .; then
    docker compose exec -T db psql -U bikehealth -d postgres -tc \
      "SELECT 1 FROM pg_database WHERE datname='bikehealth_shadow'" | grep -q 1 \
      || docker compose exec -T db psql -U bikehealth -d postgres -c "CREATE DATABASE bikehealth_shadow" >/dev/null
    run "migrations match schema (drift)" bash -c 'cd apps/api && npx prisma migrate diff \
        --from-migrations prisma/migrations \
        --to-schema-datamodel prisma/schema.prisma \
        --shadow-database-url "${SHADOW_DATABASE_URL:-postgresql://bikehealth:bikehealth@localhost:${DB_PORT:-5432}/bikehealth_shadow}" \
        --exit-code'
  else
    skip "migrations match schema (drift)" "dev db not running: docker compose up -d db"
  fi
else
  skip "production build"               "use --full"
  skip "migrations match schema (drift)" "use --full"
fi

echo
echo "── Summary ──"
printf '%s\n' "${SUMMARY[@]}"
echo "Logs: $LOG_DIR"
exit $FAILED
