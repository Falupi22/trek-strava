// Offline invariant checks for CTC Bike Health. No database, no network, no
// test framework: pure functions are called directly and Prisma delegates are
// stubbed in-process. Run from the repo root:
//
//   npx tsx .claude/skills/verify/scripts/invariants.mts
//
// Requires packages/shared to be built (npm run build --workspace=packages/shared).
// Exit code 0 = all checks passed, 1 = at least one failed.
//
// Each check encodes a rule the app depends on. When one fails, either the
// change broke a real invariant (fix the code) or the rule changed on purpose
// (update the check here AND whatever user-facing text describes it).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const api = (p: string) => new URL(`file:///${resolve(ROOT, "apps/api/src", p).replace(/\\/g, "/")}`).href;
const web = (p: string) => new URL(`file:///${resolve(ROOT, "apps/web/src", p).replace(/\\/g, "/")}`).href;

// Env the modules read at import time. Set BEFORE importing them. Never real secrets.
process.env.ENCRYPTION_KEY = "11".repeat(32);
process.env.SESSION_SECRET = "invariants-test-secret";
// Always overridden (not ??=): a DATABASE_URL left in the shell must never be
// reachable from here, even if a future check forgets to stub a query.
process.env.DATABASE_URL = "postgresql://invariants:invariants@127.0.0.1:1/none";

let failed = 0;
let passed = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${(e as Error).message}`);
  }
}
function eq(actual: unknown, expected: unknown, what = "value") {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${what}: expected ${b}, got ${a}`);
}
function ok(cond: unknown, msg: string) {
  if (!cond) throw new Error(msg);
}

const shared = await import("@bikehealth/shared");
const { COMPONENT_META, calcWear, getHealthLabel, getHealthColor } = shared;
const { monthStart, bikeStart, loadRideStats } = await import(api("bikeStats.ts"));
const { activityMonth, NO_GEAR } = await import(api("sync.ts"));
const { encrypt, decrypt } = await import(api("encryption.ts"));
const { signSession, verifySession } = await import(api("session.ts"));
const retention = await import(api("retention.ts"));
const { prisma } = await import(api("db.ts"));
const { en } = await import(web("i18n/en.ts"));
const { he } = await import(web("i18n/he.ts"));

// A purchase date in the current month → ageWear 0, so wear comes only from rides.
const now = new Date();
const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
const meta = (id: string) => COMPONENT_META.find((m) => m.id === id)!;
const rides = (km: number, climb: number, descent: number) => ({
  totalKm: km,
  totalClimbM: climb,
  totalDescentM: descent,
  lastSyncedAt: null,
});

console.log("\nComponent catalogue");
await check("exactly the 6 known component types, unique ids", () => {
  eq(
    COMPONENT_META.map((m) => m.id).sort(),
    ["bearings", "chain", "crank", "front_brake", "rear_brake", "rear_derailleur"],
    "component ids",
  );
});
await check("wear factors match the README table", () => {
  const f = Object.fromEntries(COMPONENT_META.map((m) => [m.id, [...m.wearFactors].sort()]));
  eq(f, {
    chain: ["climb", "km"],
    crank: ["km"],
    rear_derailleur: ["climb", "km"],
    front_brake: ["descent"],
    rear_brake: ["descent"],
    bearings: ["km"],
  }, "wearFactors");
});

console.log("\nWear formula (packages/shared/src/wearFormula.ts)");
await check("new component with no rides is 100% / Good", () => {
  for (const m of COMPONENT_META) {
    const r = calcWear(m, thisMonth, rides(0, 0, 0));
    eq(r.healthPercent, 100, `${m.id} health`);
    eq(r.healthLabel, "Good", `${m.id} label`);
  }
});
await check("health is clamped to 0..100 for extreme input", () => {
  for (const m of COMPONENT_META) {
    const hi = calcWear(m, thisMonth, rides(1e7, 1e7, 1e7)).healthPercent;
    const old = calcWear(m, "1990-01-01", rides(0, 0, 0)).healthPercent;
    ok(hi >= 0 && hi <= 100 && old >= 0 && old <= 100, `${m.id}: ${hi}, ${old}`);
  }
});
await check("factors a component doesn't use have no effect", () => {
  eq(calcWear(meta("crank"), thisMonth, rides(0, 50000, 50000)).healthPercent, 100, "crank vs climb/descent");
  eq(calcWear(meta("front_brake"), thisMonth, rides(50000, 50000, 0)).healthPercent, 100, "brake vs km/climb");
  eq(calcWear(meta("bearings"), thisMonth, rides(0, 50000, 50000)).healthPercent, 100, "bearings vs climb/descent");
});
await check("more riding never increases health (monotonic)", () => {
  for (const m of COMPONENT_META) {
    let prev = 101;
    for (const x of [0, 100, 500, 2000, 10000, 50000]) {
      const h = calcWear(m, thisMonth, rides(x, x, x)).healthPercent;
      ok(h <= prev, `${m.id}: health rose from ${prev} to ${h} at ${x}`);
      prev = h;
    }
  }
});
await check("older components never score higher (age wear)", () => {
  const a = calcWear(meta("chain"), "2020-01-01", rides(0, 0, 0)).healthPercent;
  const b = calcWear(meta("chain"), thisMonth, rides(0, 0, 0)).healthPercent;
  ok(a <= b, `2020 chain ${a} > new chain ${b}`);
});
await check("wear breakdown sums to 100 - health (when not clamped)", () => {
  const r = calcWear(meta("chain"), thisMonth, rides(1000, 4000, 0));
  const w = r.wearBreakdown;
  eq(100 - (w.ageWear + w.kmWear + w.climbWear + w.descentWear), r.healthPercent, "health");
});
await check("label/colour thresholds: >=70 Good, >=40 Fair, else Replace", () => {
  eq([100, 70, 69, 40, 39, 0].map(getHealthLabel), ["Good", "Good", "Fair", "Fair", "Replace", "Replace"], "labels");
  eq(getHealthColor(70), "#22c55e", "good colour");
  eq(getHealthColor(40), "#f97316", "fair colour");
  eq(getHealthColor(39), "#ef4444", "replace colour");
});

console.log("\nMonth bucketing (bikeStats.monthStart, sync.activityMonth)");
const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
await check("monthStart keeps the 1st, floors mid-month", () => {
  eq(iso(monthStart(new Date("2024-03-01T00:00:00Z"))), "2024-03-01");
  eq(iso(monthStart(new Date("2024-03-15T00:00:00Z"))), "2024-03-01");
});
await check("monthStart reads a last-of-month date as the NEXT month (legacy TZ bug)", () => {
  eq(iso(monthStart(new Date("2024-02-29T00:00:00Z"))), "2024-03-01", "leap Feb 29");
  eq(iso(monthStart(new Date("2023-02-28T00:00:00Z"))), "2023-03-01", "Feb 28");
  eq(iso(monthStart(new Date("2024-01-31T00:00:00Z"))), "2024-02-01", "Jan 31");
  eq(iso(monthStart(new Date("2024-12-31T00:00:00Z"))), "2025-01-01", "Dec 31 → next year");
  eq(iso(monthStart(new Date("2024-02-28T00:00:00Z"))), "2024-02-01", "Feb 28 in a leap year is NOT last day");
});
await check("activityMonth uses the rider's LOCAL date, falls back to UTC", () => {
  eq(iso(activityMonth({ start_date: "2024-03-01T01:00:00Z", start_date_local: "2024-02-29T23:00:00Z" })), "2024-02-01", "local");
  eq(iso(activityMonth({ start_date: "2024-03-01T01:00:00Z" })), "2024-03-01", "fallback");
});
await check("bikeStart is UTC 1st of the purchase month, null without a full date", () => {
  eq(iso(bikeStart({ purchaseYear: 2024, purchaseMonth: 3 })), "2024-03-01");
  eq(bikeStart({ purchaseYear: 2024, purchaseMonth: null }), null);
  eq(bikeStart({ purchaseYear: null, purchaseMonth: 3 }), null);
});
await check("rides with no Strava bike are bucketed under 'none'", () => eq(NO_GEAR, "none"));

console.log("\nRide attribution (bikeStats.loadRideStats, Prisma stubbed)");
const p = prisma as any;
const m = (gearId: string, month: string, km: number, n = 1) => ({
  gearId,
  month: new Date(`${month}-01T00:00:00Z`),
  totalKm: km,
  totalClimbM: km * 10,
  totalDescentM: km * 10,
  activityCount: n,
});
function stub(summary: object | null, months: object[]) {
  p.stravaSummary.findUnique = async () => summary;
  p.gearMonthSummary.findMany = async () => months;
}
const synced = { totalKm: 999, totalClimbM: 0, totalDescentM: 0, activityCount: 9, lastSyncedAt: new Date(), historyFrom: new Date("2020-01-01") };
const months = [
  m("b1", "2023-12", 50), // before bike A's purchase
  m("b1", "2024-03", 100),
  m("b1", "2024-06", 200),
  m("b2", "2024-04", 1000), // linked to bike B
  m("b9", "2024-05", 7), // Strava bike nobody linked
  m("none", "2024-05", 3), // no bike set in Strava
];
const bikes = [
  { id: "A", stravaGearId: "b1", purchaseYear: 2024, purchaseMonth: 1 },
  { id: "B", stravaGearId: "b2", purchaseYear: 2024, purchaseMonth: 1 },
  { id: "U", stravaGearId: null, purchaseYear: 2024, purchaseMonth: 1 },
];
await check("linked bike counts only its gear, from its purchase month", async () => {
  stub(synced, months);
  const s = await loadRideStats("u", bikes);
  eq(s.bikes.get("A").totals.totalKm, 300, "bike A km");
  eq(s.bikes.get("B").totals.totalKm, 1000, "bike B km");
});
await check("unlinked bike gets every ride no linked bike claims (incl. 'none')", async () => {
  stub(synced, months);
  const s = await loadRideStats("u", bikes);
  eq(s.bikes.get("U").totals.totalKm, 10, "unlinked km");
});
await check("no ride is counted for two bikes", async () => {
  stub(synced, months);
  const s = await loadRideStats("u", bikes);
  const sumBikes = ["A", "B", "U"].reduce((t, id) => t + s.bikes.get(id).totals.totalKm, 0);
  const sumAfterPurchase = months.filter((r) => r.month >= new Date("2024-01-01")).reduce((t, r) => t + r.totalKm, 0);
  eq(sumBikes, sumAfterPurchase, "sum over bikes");
});
await check("pre-purchase rides on a linked gear are reported, not counted", async () => {
  stub(synced, months);
  const s = await loadRideStats("u", bikes);
  eq(s.bikes.get("A").beforePurchase?.totalKm, 50, "beforePurchase km");
  eq(s.bikes.get("B").beforePurchase, null, "none before purchase");
  eq(s.bikes.get("U").beforePurchase, null, "unlinked bikes never report it");
});
await check("component counts from the LATER of its date and the bike's purchase", async () => {
  stub(synced, months);
  const a = (await loadRideStats("u", bikes)).bikes.get("A");
  eq(a.since(new Date("2024-06-01T00:00:00Z")).totalKm, 200, "replaced in June");
  eq(a.since(new Date("2020-01-01T00:00:00Z")).totalKm, 300, "dated before the bike: clamped to purchase");
  eq(a.since(new Date("2024-05-31T00:00:00Z")).totalKm, 200, "legacy last-of-May date counts from June");
});
await check("legacy totals (historyFrom null) → needsRebuild, unlinked keeps overall", async () => {
  stub({ ...synced, historyFrom: null }, []);
  const s = await loadRideStats("u", bikes);
  eq(s.needsRebuild, true, "needsRebuild");
  eq(s.bikes.get("U").totals.totalKm, 999, "unlinked fallback");
  eq(s.bikes.get("A").totals.totalKm, 0, "linked fallback");
});
await check("no summary yet → zeros, lastSyncedAt null, no rebuild flag", async () => {
  stub(null, []);
  const s = await loadRideStats("u", bikes);
  eq([s.overall.totalKm, s.lastSyncedAt, s.needsRebuild], [0, null, false]);
});

console.log("\nSecurity primitives");
await check("token encryption round-trips, uses a fresh IV, rejects tampering", () => {
  const c1 = encrypt("secret-token");
  const c2 = encrypt("secret-token");
  eq(decrypt(c1), "secret-token", "round trip");
  ok(c1 !== c2, "two encryptions of the same token are identical (IV reuse)");
  ok(!c1.includes("secret-token"), "plaintext visible in ciphertext");
  const [iv, tag, enc] = c1.split(":");
  const flipped = enc.slice(0, -1) + (enc.endsWith("0") ? "1" : "0");
  let threw = false;
  try { decrypt([iv, tag, flipped].join(":")); } catch { threw = true; }
  ok(threw, "tampered ciphertext decrypted without error (GCM tag not checked)");
});
await check("session JWT round-trips and rejects a tampered token", async () => {
  const tok = await signSession({ userId: "u1", stravaAthleteId: 42 });
  const s = await verifySession(tok);
  eq([s.userId, s.stravaAthleteId], ["u1", 42]);
  const parts = tok.split(".");
  const bad = [parts[0], parts[1], parts[2].slice(0, -2) + (parts[2].endsWith("AA") ? "BB" : "AA")].join(".");
  let threw = false;
  try { await verifySession(bad); } catch { threw = true; }
  ok(threw, "tampered JWT accepted");
});

console.log("\nPolicy text ↔ code (Strava API agreement / privacy policy)");
const privacy = readFileSync(resolve(ROOT, "apps/web/src/pages/PrivacyPage.tsx"), "utf8");
await check(`privacy page states the ${retention.SUMMARY_MAX_AGE_DAYS}-day cache limit`, () => {
  ok(privacy.includes(`${retention.SUMMARY_MAX_AGE_DAYS} days`), `"${retention.SUMMARY_MAX_AGE_DAYS} days" not found in PrivacyPage.tsx — retention.ts and the policy disagree`);
});
await check(`privacy page states the ${retention.INACTIVE_AFTER_DAYS}-day inactivity cutoff`, () => {
  ok(privacy.includes(`${retention.INACTIVE_AFTER_DAYS} days`), `"${retention.INACTIVE_AFTER_DAYS} days" not found in PrivacyPage.tsx — retention.ts and the policy disagree`);
});
await check("retention: inactive users stop syncing before their data is purged", () => {
  ok(retention.INACTIVE_AFTER_DAYS > 0 && retention.SUMMARY_MAX_AGE_DAYS > 0, "non-positive retention constant");
  ok(retention.SUMMARY_MAX_AGE_DAYS <= 7, "Strava caching limit is 7 days; SUMMARY_MAX_AGE_DAYS exceeds it");
});

console.log("\ni18n (apps/web/src/i18n)");
await check("both dictionaries name every component type", () => {
  const ids = COMPONENT_META.map((x) => x.id).sort();
  eq(Object.keys(en.components).sort(), ids, "en.components");
  eq(Object.keys(he.components).sort(), ids, "he.components");
});
await check("both dictionaries name every health label", () => {
  eq(Object.keys(en.health).sort(), ["Fair", "Good", "Replace"], "en.health");
  eq(Object.keys(he.health).sort(), ["Fair", "Good", "Replace"], "he.health");
});
await check("he is RTL / he-IL, en is LTR / en-US", () => {
  eq([he.dir, he.locale, en.dir, en.locale], ["rtl", "he-IL", "ltr", "en-US"]);
});
await check("months arrays have 12 entries in both languages", () => {
  eq([en.months.length, he.months.length], [12, 12]);
});
await check("no empty strings in either dictionary", () => {
  const empties: string[] = [];
  const walk = (o: unknown, path: string) => {
    if (typeof o === "string" && o.trim() === "") empties.push(path);
    else if (o && typeof o === "object") for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
  };
  walk(en, "en");
  walk(he, "he");
  ok(empties.length === 0, `empty strings: ${empties.join(", ")}`);
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
