---
name: api-endpoint
description: Add or change a Fastify route in CTC Bike Health (apps/api/src/routes/*) and its typed client in apps/web/src/api/* — auth preHandler, ownership scoping by session userId, input validation that returns 400 instead of 500, per-user rate limits for Strava-spending endpoints, DTO shaping and BigInt handling. Use for any new/changed endpoint, request body, query param or response shape.
---

# Adding or changing an API endpoint

Routes live in `apps/api/src/routes/{auth,bikes,strava}.ts`, each a Fastify plugin registered
in `server.ts`. The web client calls them through `apiFetch` in `apps/web/src/api/client.ts`
(same-origin; Vite proxies `/api/` and `/auth` in dev, nginx in prod — **new top-level path
prefixes need both `vite.config.ts` and `nginx.conf` updated**).

## Route checklist

1. **Auth:** `{ preHandler: requireAuth }` for anything user-specific. Read the user with
   `const { userId } = (req as any).session;`. Never take a user id from params/body.
2. **Ownership in the query, not after it.** Look up with the user in the `where`:
   `prisma.bike.findFirst({ where: { id: bikeId, userId } })`,
   `prisma.bikeComponent.findFirst({ where: { id, bike: { userId } } })`.
   Return **404** (not 403) when not found/not owned — don't reveal that the id exists.
   Browser page visits never see these: `redirectBrowserNotFound` (onSend hook,
   `middleware/browserRedirect.ts`) turns any 404 into a redirect to `/dashboard` or `/`, and
   `requireAuth` does the same for 401. Keep returning plain status codes from routes.
3. **Validate every field by hand** (the codebase's pattern — see `validate()` and
   `parseComponentDate()` in `routes/bikes.ts`): type, length caps, integer ranges, regex for
   ids, no future dates (`notFuture` with its one-day slack). Bad input → `400 { error }`.
   Never let `new Date(garbage)` or a Prisma error turn bad input into a 500.
4. **Rate limits:** a global 100/min per user (or IP) already applies. Endpoints that spend the
   shared Strava budget, or do expensive writes, add
   `userRateLimit("<name>", max, windowMs)` **after** `requireAuth` in the preHandler array.
5. **Multi-row invariants in a transaction** (e.g. exactly one `isDefault` bike per user —
   clear-then-set inside `prisma.$transaction`).
6. **Background work** (syncs) is fire-and-forget with a logged `.catch`, never awaited in the
   request: `syncUser(userId).catch((err) => req.log.error({ err }, "[x] ..."))`.
7. **Responses:** return an explicit DTO (see `bikeDto`) — never a raw Prisma row (leaks fields,
   and `BigInt` throws on JSON serialisation: use `.toString()`). Dates as ISO strings; component
   dates as `YYYY-MM-DD`. Errors are always `{ error: string }` — the web client shows that
   message to the user, so keep it human-readable (and note the UI may need a translated version).
8. **Logging:** `req.log` / `logger` (pino). Never log tokens, cookies or full Strava payloads.
9. **Webhook-style public routes** authenticate explicitly (see `validWebhookSecret`).

## Web client

- Add a typed method to the matching `apps/web/src/api/*.ts` object (`bikesApi`, `stravaApi`);
  paths are relative without a leading slash (`"api/bikes"`).
- Use TanStack Query; invalidate the affected keys (`["bikes"]`, `["strava-summary"]`, …) on
  mutation success.
- A 401 from any call redirects to `/` — don't handle it per call.
- If the response shape is shared with the API, prefer a type in `packages/shared/src/types.ts`.

## Verify

```bash
bash .claude/skills/verify/scripts/check.sh
npx tsx .claude/skills/smoke-test/scripts/smoke.mts   # stack up first
```

Add `step()`s to `smoke.mts` for the new route: happy path, each validation 400, another
user's resource → 404, and the response fields the web client reads. Also run
`strava-compliance` if the route touches Strava data or calls.
