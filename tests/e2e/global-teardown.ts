import { spawnSync } from "node:child_process";

/** Always drop the scratch database afterwards (the script refuses to touch anything not named dbtest_*). */
export default function globalTeardown() {
  spawnSync(process.execPath, ["--import", "tsx", "scripts/e2e-seed.ts", "--drop"], { stdio: "inherit" });
}
