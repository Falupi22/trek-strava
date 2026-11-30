// Creates (or removes) the throwaway users the browser tests sign in as.
// Run by global-setup.ts / global-teardown.ts; not meant to be run by hand.
//
//   npx tsx e2e/scripts/seed.mts seed <outFile> <project> [<project>…]
//   npx tsx e2e/scripts/seed.mts cleanup
//
// Each Playwright project (browser) gets its own users, so per-user rate limits
// and parallel tests in different browsers never share state. Users are
// written straight into the LOCAL dev database and get a real session cookie
// signed with the stack's SESSION_SECRET, so no Strava login (and no Strava
// API call) is ever needed.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const api = (p: string) => new URL(`file:///${resolve(ROOT, "apps/api/src", p).replace(/\\/g, "/")}`).href;

const PREFIX = "E2E "; // display-name prefix of every user this script creates

process.env.DATABASE_URL ??= `postgresql://bikehealth:bikehealth@localhost:${process.env.DB_PORT ?? "5432"}/bikehealth`;
const host = new URL(process.env.DATABASE_URL).hostname;
if (!["localhost", "127.0.0.1", "::1", "db"].includes(host)) {
  console.error(`Refusing to run: DATABASE_URL host "${host}" is not local.`);
  process.exit(2);
}

// The API container loads SESSION_SECRET from .env; sign with the same one.
if (!process.env.SESSION_SECRET) {
  try {
    const line = readFileSync(resolve(ROOT, ".env"), "utf8").split(/\r?\n/).find((l) => l.startsWith("SESSION_SECRET="));
    process.env.SESSION_SECRET = line?.slice("SESSION_SECRET=".length).trim().replace(/^["']|["']$/g, "");
  } catch { /* handled below */ }
}
if (!process.env.SESSION_SECRET) {
  console.error("SESSION_SECRET not found in env or .env.");
  process.exit(2);
}

const { prisma } = await import(api("db.ts"));
const { signSession } = await import(api("session.ts"));
const { COMPONENT_META } = await import("@bikehealth/shared");

// Throwaway athlete ids far outside Strava's real range.
const athleteId = () => BigInt(9_100_000_000_000 + Math.floor(Math.random() * 1e9));
const SPARE = 6; // throwaway synced users per project (see Users.spare in tests/fixtures.ts)
const purchase = new Date("2024-01-01T00:00:00Z");

async function user(name: string, opts: { bike?: boolean; synced?: boolean }) {
  const u = await prisma.user.create({
    data: {
      stravaAthleteId: athleteId(),
      displayName: `${PREFIX}${name}`,
      ...(opts.synced && {
        // Covers all history, so nothing triggers a Strava sync.
        stravaSummary: {
          create: {
            totalKm: 320, totalClimbM: 4100, totalDescentM: 4100, activityCount: 12,
            lastSyncedAt: new Date(), historyFrom: new Date("2000-01-01T00:00:00Z"),
          },
        },
        gearMonths: {
          create: [{ gearId: "none", month: new Date("2024-03-01T00:00:00Z"), totalKm: 320, totalClimbM: 4100, totalDescentM: 4100, activityCount: 12 }],
        },
      }),
      ...(opts.bike && {
        bikes: {
          create: {
            brand: "Trek", model: "E2E Fuel", purchaseYear: 2024, purchaseMonth: 1, isDefault: true,
            components: { create: COMPONENT_META.map((m: any) => ({ componentType: m.id, purchaseDate: purchase })) },
          },
        },
      }),
    },
  });
  const token = await signSession({ userId: u.id, stravaAthleteId: Number(u.stravaAthleteId) });
  return { id: u.id, name: u.displayName, token };
}

const [mode, outFile, ...projects] = process.argv.slice(2);

try {
  if (mode === "cleanup") {
    const { count } = await prisma.user.deleteMany({
      where: { displayName: { startsWith: PREFIX }, stravaAthleteId: { gte: 9_000_000_000_000n } },
    });
    console.log(`removed ${count} e2e users`);
  } else if (mode === "seed" && outFile && projects.length) {
    const out: Record<string, unknown> = {};
    for (const p of projects) {
      const gone = await user(`${p} gone`, {});
      await prisma.user.delete({ where: { id: gone.id } }); // valid JWT, user no longer exists
      out[p] = {
        synced: await user(`${p} synced`, { bike: true, synced: true }), // → dashboard
        noBikes: await user(`${p} no bikes`, {}), // → setup
        unsynced: await user(`${p} unsynced`, { bike: true }), // → processing
        gone,
        // Each multi-session test disconnects (deletes) one of these, so none is shared.
        spare: await Promise.all(
          Array.from({ length: SPARE }, (_, i) => user(`${p} spare ${i}`, { bike: true, synced: true })),
        ),
        spareUnsynced: await user(`${p} spare unsynced`, { bike: true }),
      };
    }
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify(out, null, 2));
    console.log(`seeded e2e users for: ${projects.join(", ")}`);
  } else {
    console.error("usage: seed.mts seed <outFile> <project>… | seed.mts cleanup");
    process.exitCode = 2;
  }
} finally {
  await prisma.$disconnect();
}
