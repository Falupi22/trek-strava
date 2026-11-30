// End-to-end smoke test against the LOCAL dev stack (docker compose).
// Seeds throwaway users directly in Postgres, mints real session cookies with
// the stack's SESSION_SECRET, and drives the HTTP API the way the web app does.
// Never touches Strava: seeded users have no Strava token and the seeded
// summary already covers their history, so no sync is triggered.
//
//   docker compose up -d --build        # db, migrate, api, web
//   npx tsx .claude/skills/smoke-test/scripts/smoke.mts
//
// Env overrides: API_URL (default http://localhost:3000),
//                DATABASE_URL (default the compose db on localhost:5432).
// Everything it creates is deleted at the end, pass or fail.

import { readFileSync } from "node:fs";
import { get } from "node:http";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const api = (p: string) => new URL(`file:///${resolve(ROOT, "apps/api/src", p).replace(/\\/g, "/")}`).href;

const API = (process.env.API_URL ?? "http://localhost:3000").replace(/\/$/, "");
// DB_PORT: use when something else (e.g. a Postgres installed on Windows) owns 5432.
process.env.DATABASE_URL ??= `postgresql://bikehealth:bikehealth@localhost:${process.env.DB_PORT ?? "5432"}/bikehealth`;

// Hard guard: this script writes and deletes rows. Local databases only.
const dbHost = new URL(process.env.DATABASE_URL).hostname;
if (!["localhost", "127.0.0.1", "::1", "db"].includes(dbHost)) {
  console.error(`Refusing to run: DATABASE_URL host "${dbHost}" is not local.`);
  process.exit(2);
}
if (!/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(API)) {
  console.error(`Refusing to run: API_URL "${API}" is not local.`);
  process.exit(2);
}

// The API container gets SESSION_SECRET from .env (env_file). Use the same one.
function envFile(key: string): string | undefined {
  try {
    const line = readFileSync(resolve(ROOT, ".env"), "utf8")
      .split(/\r?\n/)
      .find((l) => l.startsWith(`${key}=`));
    return line?.slice(key.length + 1).trim().replace(/^["']|["']$/g, "");
  } catch {
    return undefined;
  }
}
process.env.SESSION_SECRET ??= envFile("SESSION_SECRET");
if (!process.env.SESSION_SECRET) {
  console.error("SESSION_SECRET not found in env or .env — the minted cookies wouldn't verify.");
  process.exit(2);
}

const { prisma } = await import(api("db.ts"));
const { signSession } = await import(api("session.ts"));
const { COMPONENT_META, calcWear } = await import("@bikehealth/shared");

let failed = 0;
let passed = 0;
async function step(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${(e as Error).message}`);
  }
}
function expect(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

async function call(method: string, path: string, cookie?: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    redirect: "manual",
    headers: {
      ...(cookie ? { cookie: `session=${cookie}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
  return { status: res.status, json, text };
}

// A browser page visit (Sec-Fetch-Mode: navigate). Uses node:http, not fetch():
// Node's fetch always sends Sec-Fetch-Mode: cors, overriding ours.
function visit(path: string, cookie?: string, headers: Record<string, string> = {
  "sec-fetch-mode": "navigate",
  accept: "text/html,application/xhtml+xml",
}) {
  return new Promise<{ status: number; location: string; vary: string }>((ok, fail) => {
    get(`${API}${path}`, { headers: { ...headers, ...(cookie ? { cookie: `session=${cookie}` } : {}) } }, (res) => {
      res.resume();
      ok({
        status: res.statusCode ?? 0,
        location: String(res.headers.location ?? ""),
        vary: String(res.headers.vary ?? ""),
      });
    }).on("error", fail);
  });
}
const toHome = (loc: string) => loc.endsWith("/") && !loc.includes("/api/") && !loc.endsWith("/dashboard");
const toDashboard = (loc: string) => loc.endsWith("/dashboard");

// Throwaway athlete ids far outside Strava's real range.
const athleteId = () => BigInt(9_000_000_000_000 + Math.floor(Math.random() * 1e9));
const created: string[] = [];

async function seedUser(name: string) {
  const user = await prisma.user.create({
    data: {
      stravaAthleteId: athleteId(),
      displayName: name,
      // History already covers any purchase year >= 2000, so creating bikes
      // doesn't trigger a Strava sync (see needsHistory in routes/bikes.ts).
      stravaSummary: {
        create: {
          totalKm: 120, totalClimbM: 1200, totalDescentM: 1200, activityCount: 3,
          lastSyncedAt: new Date(), historyFrom: new Date("2000-01-01T00:00:00Z"),
        },
      },
      gearMonths: {
        create: [
          { gearId: "b111", month: new Date("2023-11-01T00:00:00Z"), totalKm: 40, totalClimbM: 400, totalDescentM: 400, activityCount: 1 },
          { gearId: "b111", month: new Date("2024-03-01T00:00:00Z"), totalKm: 100, totalClimbM: 1000, totalDescentM: 1000, activityCount: 1 },
          { gearId: "none", month: new Date("2024-05-01T00:00:00Z"), totalKm: 20, totalClimbM: 200, totalDescentM: 200, activityCount: 1 },
        ],
      },
    },
  });
  created.push(user.id);
  const token = await signSession({ userId: user.id, stravaAthleteId: Number(user.stravaAthleteId) });
  return { user, token };
}

try {
  console.log(`\nSmoke test → ${API}`);

  await step("API is up (/health)", async () => {
    const r = await call("GET", "/health");
    expect(r.status === 200 && r.json?.status === "ok", `got ${r.status} ${r.text}`);
  });

  const A = await seedUser("Smoke Tester A");
  const B = await seedUser("Smoke Tester B");
  let linkedId = "";
  let unlinkedId = "";

  console.log("\nAuth");
  await step("no cookie → 401", async () => {
    const r = await call("GET", "/api/bikes");
    expect(r.status === 401, `got ${r.status}`);
  });
  await step("browser visit without a session → redirect to the landing page", async () => {
    for (const headers of [
      { "sec-fetch-mode": "navigate", accept: "text/html,application/xhtml+xml" },
      { accept: "text/html,application/xhtml+xml" }, // browsers without Fetch Metadata
    ]) {
      const { status, location, vary } = await visit("/api/bikes", undefined, headers);
      expect(status === 302 && toHome(location), `got ${status} → "${location}"`);
      expect(/sec-fetch-mode/i.test(vary), `missing Vary: Sec-Fetch-Mode (got "${vary}")`);
    }
  });
  await step("app fetch() without a session still gets 401 JSON (no redirect)", async () => {
    const r = await fetch(`${API}/api/bikes`, {
      redirect: "manual",
      headers: { "sec-fetch-mode": "cors", accept: "*/*" },
    });
    expect(r.status === 401, `got ${r.status}`);
    expect((await r.json()).error, "no { error } body");
  });
  await step("forged cookie → 401", async () => {
    const r = await call("GET", "/api/bikes", A.token.slice(0, -4) + "AAAA");
    expect(r.status === 401, `got ${r.status}`);
  });
  await step("/auth/me returns the user, athlete id as a string (BigInt-safe)", async () => {
    const r = await call("GET", "/auth/me", A.token);
    expect(r.status === 200, `got ${r.status} ${r.text}`);
    expect(r.json.displayName === "Smoke Tester A", `name ${r.json.displayName}`);
    expect(typeof r.json.stravaAthleteId === "string", "stravaAthleteId should be a string");
  });

  console.log("\nBike validation");
  for (const [label, body] of [
    ["empty brand", { brand: "" }],
    ["future purchase year", { brand: "Trek", purchaseYear: new Date().getFullYear() + 1, purchaseMonth: 1 }],
    ["month 13", { brand: "Trek", purchaseYear: 2024, purchaseMonth: 13 }],
    ["malformed component date", { brand: "Trek", purchaseYear: 2024, purchaseMonth: 1, components: { chain: { purchaseDate: "2024-13-45" } } }],
    ["bad Strava gear id", { brand: "Trek", stravaGearId: "../etc" }],
  ] as const) {
    await step(`${label} → 400 (not 500)`, async () => {
      const r = await call("POST", "/api/bikes", A.token, body);
      expect(r.status === 400, `got ${r.status} ${r.text}`);
    });
  }

  console.log("\nBikes & ride attribution");
  await step("create linked bike → 201, first bike becomes default", async () => {
    const r = await call("POST", "/api/bikes", A.token, {
      brand: "Trek", model: "Smoke", purchaseYear: 2024, purchaseMonth: 1,
      stravaGearId: "b111", stravaGearName: "My Trek",
    });
    expect(r.status === 201, `got ${r.status} ${r.text}`);
    expect(r.json.isDefault === true, "first bike not default");
    linkedId = r.json.id;
  });
  await step("same Strava gear on a second bike → 409", async () => {
    const r = await call("POST", "/api/bikes", A.token, { brand: "Other", stravaGearId: "b111" });
    expect(r.status === 409, `got ${r.status} ${r.text}`);
  });
  await step("create unlinked bike with a replaced chain → 201, not default", async () => {
    const r = await call("POST", "/api/bikes", A.token, {
      brand: "Other", purchaseYear: 2024, purchaseMonth: 1,
      components: { chain: { purchaseDate: "2024-06-01", brand: "KMC X12" } },
    });
    expect(r.status === 201, `got ${r.status} ${r.text}`);
    expect(r.json.isDefault === false, "second bike stole default");
    unlinkedId = r.json.id;
  });
  await step("list: linked bike counts its gear from purchase; pre-purchase reported", async () => {
    const r = await call("GET", "/api/bikes", A.token);
    expect(r.status === 200 && r.json.length === 2, `got ${r.status} len ${r.json?.length}`);
    const linked = r.json.find((b: any) => b.id === linkedId);
    const unlinked = r.json.find((b: any) => b.id === unlinkedId);
    expect(linked.stats.totalKm === 100, `linked km ${linked.stats.totalKm} (want 100)`);
    expect(linked.beforePurchase?.totalKm === 40, `beforePurchase ${JSON.stringify(linked.beforePurchase)}`);
    expect(unlinked.stats.totalKm === 20, `unlinked km ${unlinked.stats.totalKm} (want 20: the 'none' rides)`);
    const tally = linked.health.Good + linked.health.Fair + linked.health.Replace;
    expect(tally === 6, `health tally covers ${tally} components`);
  });
  await step("components: 6 per bike, health equals the shared wear formula", async () => {
    const r = await call("GET", `/api/bikes/${linkedId}/components`, A.token);
    expect(r.status === 200, `got ${r.status} ${r.text}`);
    expect(r.json.components.length === COMPONENT_META.length, `got ${r.json.components.length} components`);
    for (const c of r.json.components) {
      const meta = COMPONENT_META.find((m: any) => m.id === c.type);
      const want = calcWear(meta, c.purchaseDate, r.json.stravaSummary).healthPercent;
      expect(c.healthPercent === want, `${c.type}: API ${c.healthPercent} vs formula ${want}`);
    }
  });
  await step("replaced component counts only rides since its own month", async () => {
    const r = await call("GET", `/api/bikes/${unlinkedId}/components`, A.token);
    const chain = r.json.components.find((c: any) => c.type === "chain");
    const crank = r.json.components.find((c: any) => c.type === "crank");
    expect(chain.countedKm === 0, `chain (June) counted ${chain.countedKm} km; the May ride predates it`);
    expect(crank.countedKm === 20, `crank counted ${crank.countedKm} km (want 20)`);
    expect(chain.brand === "KMC X12", `chain brand ${chain.brand}`);
  });
  await step("PATCH component: future date → 400, valid date → 200 with health", async () => {
    const list = await call("GET", `/api/bikes/${linkedId}/components`, A.token);
    const id = list.json.components[0].id;
    const bad = await call("PATCH", `/api/components/${id}`, A.token, { purchaseDate: `${new Date().getFullYear() + 1}-01-01` });
    expect(bad.status === 400, `future: ${bad.status}`);
    const good = await call("PATCH", `/api/components/${id}`, A.token, { purchaseDate: "2024-04-01" });
    expect(good.status === 200 && typeof good.json.healthPercent === "number", `valid: ${good.status} ${good.text}`);
    expect(good.json.countedKm === 0, `counted ${good.json.countedKm} after moving past the March ride`);
  });

  console.log("\nIsolation between users");
  await step("user B can't read A's components", async () => {
    const r = await call("GET", `/api/bikes/${linkedId}/components`, B.token);
    expect(r.status === 404, `got ${r.status}`);
  });
  await step("user B can't edit, default or delete A's bike", async () => {
    const list = await call("GET", `/api/bikes/${linkedId}/components`, A.token);
    const compId = list.json.components[0].id;
    for (const [m, p, body] of [
      ["PATCH", `/api/components/${compId}`, { brand: "pwned" }],
      ["PATCH", `/api/bikes/${linkedId}`, { brand: "pwned" }],
      ["POST", `/api/bikes/${linkedId}/default`, undefined],
      ["DELETE", `/api/bikes/${linkedId}`, undefined],
    ] as const) {
      const r = await call(m, p, B.token, body);
      expect(r.status === 404, `${m} ${p}: got ${r.status}`);
    }
  });
  await step("user B's list is empty", async () => {
    const r = await call("GET", "/api/bikes", B.token);
    expect(r.status === 200 && r.json.length === 0, `got ${r.status} len ${r.json?.length}`);
  });

  console.log("\nBrowser visits to a missing page (404)");
  await step("unknown API URL, signed out → landing page", async () => {
    const r = await visit("/api/no-such-page");
    expect(r.status === 302 && toHome(r.location), `got ${r.status} → "${r.location}"`);
    expect(/sec-fetch-mode/i.test(r.vary), `missing Vary (got "${r.vary}")`);
  });
  await step("unknown API URL, signed in → dashboard", async () => {
    const r = await visit("/api/no-such-page", A.token);
    expect(r.status === 302 && toDashboard(r.location), `got ${r.status} → "${r.location}"`);
  });
  await step("another user's bike, signed in → dashboard (not revealed)", async () => {
    const r = await visit(`/api/bikes/${linkedId}/components`, B.token);
    expect(r.status === 302 && toDashboard(r.location), `got ${r.status} → "${r.location}"`);
  });
  await step("expired/forged session on an unknown URL counts as signed out", async () => {
    const r = await visit("/api/no-such-page", A.token.slice(0, -4) + "AAAA");
    expect(r.status === 302 && toHome(r.location), `got ${r.status} → "${r.location}"`);
  });
  await step("app fetch() of an unknown URL still gets 404 JSON (no redirect)", async () => {
    const r = await call("GET", "/api/no-such-page", A.token);
    expect(r.status === 404 && r.json, `got ${r.status} ${r.text}`);
  });

  console.log("\nDefault bike");
  await step("exactly one default after switching; deleting it hands default on", async () => {
    const sw = await call("POST", `/api/bikes/${unlinkedId}/default`, A.token);
    expect(sw.status === 200, `switch: ${sw.status}`);
    let list = (await call("GET", "/api/bikes", A.token)).json;
    expect(list.filter((b: any) => b.isDefault).length === 1, "not exactly one default");
    expect(list.find((b: any) => b.isDefault).id === unlinkedId, "default didn't move");
    const del = await call("DELETE", `/api/bikes/${unlinkedId}`, A.token);
    expect(del.status === 200, `delete: ${del.status}`);
    list = (await call("GET", "/api/bikes", A.token)).json;
    expect(list.length === 1 && list[0].isDefault, "remaining bike didn't become default");
  });

  console.log("\nWebhook auth");
  await step("wrong webhook secret → 404 (path not revealed)", async () => {
    const g = await call("GET", "/api/strava/webhook/not-the-secret?hub.mode=subscribe&hub.challenge=x&hub.verify_token=x");
    const p = await call("POST", "/api/strava/webhook/not-the-secret", undefined, { object_type: "athlete", owner_id: 1, updates: { authorized: "false" } });
    expect(g.status === 404 && p.status === 404, `GET ${g.status}, POST ${p.status}`);
  });

  console.log("\nDisconnect (Strava compliance: delete everything)");
  await step("disconnect deletes user, bikes, components and all ride totals", async () => {
    const r = await call("POST", "/auth/disconnect", A.token);
    expect(r.status === 200 && r.json?.success, `got ${r.status} ${r.text}`);
    const left = await Promise.all([
      prisma.user.count({ where: { id: A.user.id } }),
      prisma.bike.count({ where: { userId: A.user.id } }),
      prisma.bikeComponent.count({ where: { bike: { userId: A.user.id } } }),
      prisma.stravaSummary.count({ where: { userId: A.user.id } }),
      prisma.gearMonthSummary.count({ where: { userId: A.user.id } }),
      prisma.stravaToken.count({ where: { userId: A.user.id } }),
    ]);
    expect(left.every((n: number) => n === 0), `rows left [user,bike,comp,summary,months,token] = ${left}`);
  });
  await step("old session cookie is rejected after disconnect", async () => {
    const r = await call("GET", "/api/bikes", A.token);
    expect(r.status === 401, `got ${r.status}`);
  });
} catch (e) {
  failed++;
  console.log(`  FAIL setup: ${(e as Error).message}`);
  if (/ECONNREFUSED|fetch failed|Can't reach database/i.test(String(e))) {
    console.log("       Is the stack up?  docker compose up -d --build");
  }
} finally {
  await prisma.user.deleteMany({ where: { id: { in: created } } }).catch(() => {});
  await prisma.$disconnect();
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
