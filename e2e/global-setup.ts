import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import type { FullConfig } from "@playwright/test";

export const USERS_FILE = resolve(__dirname, ".auth/users.json");

// Seeds one set of throwaway users per browser project before any test runs.
export default async function globalSetup(config: FullConfig) {
  const base = config.projects[0].use.baseURL!;
  const res = await fetch(`${base}/api/strava/summary`).catch(() => null);
  if (!res) {
    throw new Error(`The web app isn't reachable at ${base}. Start the stack: docker compose up -d --build`);
  }
  execFileSync(
    "npx",
    ["tsx", "e2e/scripts/seed.mts", "seed", USERS_FILE, ...config.projects.map((p) => p.name)],
    { cwd: resolve(__dirname, ".."), stdio: "inherit", shell: process.platform === "win32" },
  );
}
