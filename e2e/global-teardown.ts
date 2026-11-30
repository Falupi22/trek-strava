import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { resolve } from "node:path";
import { USERS_FILE } from "./global-setup";

// Removes every user the run created (and any left by an interrupted run).
export default async function globalTeardown() {
  execFileSync("npx", ["tsx", "e2e/scripts/seed.mts", "cleanup"], {
    cwd: resolve(__dirname, ".."),
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  rmSync(USERS_FILE, { force: true }); // holds session tokens: don't leave it around
}
