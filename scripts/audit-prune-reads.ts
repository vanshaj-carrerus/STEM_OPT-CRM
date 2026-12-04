/**
 * One-off clean-up: remove the old "read" (page-view) rows from the audit log. New page views are no longer recorded.
 * The audit collection rejects updates/deletes on purpose, so this goes through the raw collection and ONLY ever touches
 * documents whose action is exactly "read" — create/update/delete/approve/login/export/download rows are never matched.
 *
 *   npm run audit:prune-reads            dry run: shows how many rows would be removed (changes nothing)
 *   npm run audit:prune-reads -- --apply remove them
 */
import { loadEnvFile } from "node:process";

try {
  loadEnvFile(".env.local");
} catch {}

async function main() {
  const apply = process.argv.includes("--apply");
  const { connectDb } = await import("../src/lib/db/connect");
  const mongoose = await connectDb();
  const col = mongoose.connection.db!.collection("audit_events");
  const [reads, total] = await Promise.all([col.countDocuments({ action: "read" }), col.countDocuments({})]);
  console.log(`Database "${mongoose.connection.name}": ${reads} "read" rows of ${total} audit rows.`);
  if (!apply) {
    console.log("Dry run — nothing removed. Re-run with --apply to delete the read rows.");
  } else {
    const res = await col.deleteMany({ action: "read" });
    console.log(`Removed ${res.deletedCount} read rows. ${await col.countDocuments({})} audit rows remain (all changes / sensitive actions).`);
  }
  await mongoose.disconnect();
}
main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
