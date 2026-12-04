import { spawnSync } from "node:child_process";

/** Reset + seed the scratch database before the suite (the server is already up but has not touched the DB yet). */
export default function globalSetup() {
  const r = spawnSync(process.execPath, ["--import", "tsx", "scripts/e2e-seed.ts"], { stdio: "inherit" });
  if (r.status !== 0) throw new Error("e2e seed failed");
}
