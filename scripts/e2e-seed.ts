/**
 * Seeds a SCRATCH database (dbtest_e2e_pw — never the real one) for the Playwright suite: one user + live session per
 * role, and a handful of SYNTHETIC records (no real people). Writes tokens/ids to .e2e/state.json.
 *   tsx scripts/e2e-seed.ts            seed
 *   tsx scripts/e2e-seed.ts --drop     drop the scratch database
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { loadEnvFile } from "node:process";

try {
  loadEnvFile(".env.local");
} catch {}

export const E2E_DB = "dbtest_e2e_pw";
process.env.MONGODB_DB = E2E_DB;
process.env.MAIL_MODE = "console";
process.env.DOCS_DIR = ".e2e/docs"; // encrypted test files live here, never in the real document folder
delete process.env.EMAIL_USER;
delete process.env.EMAIL_PASS;

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const ROLES = ["super_admin", "compliance_manager", "compliance_associate", "payroll_preparer", "payroll_approver", "finance_operator", "finance_approver", "auditor"] as const;

async function main() {
  const { connectDb } = await import("../src/lib/db/connect");
  const mongoose = await connectDb();
  if (!mongoose.connection.name.startsWith("dbtest_")) throw new Error(`Safety stop: "${mongoose.connection.name}" is not a scratch database`);

  await mongoose.connection.dropDatabase();
  if (process.argv.includes("--drop")) {
    console.log(`Dropped ${mongoose.connection.name}`);
    await mongoose.disconnect();
    return;
  }
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));

  const { User } = await import("../src/lib/db/models/user");
  const { Session } = await import("../src/lib/db/models/session");
  const { Candidate } = await import("../src/lib/db/models/candidate");

  const users: Record<string, { id: string; token: string; name: string; email: string }> = {};
  const actors: Record<string, never> = {};
  for (const role of ROLES) {
    const name = `E2E ${role.replace(/_/g, " ")}`;
    const email = `${role}@e2e.test`;
    const u = await User.create({ name, email, role, passwordHash: "x", emailVerified: true });
    const token = randomBytes(24).toString("base64url");
    await Session.create({ userId: String(u._id), tokenHash: sha256(token), stage: "active", expiresAt: new Date(Date.now() + 12 * 3600_000), idleExpiresAt: new Date(Date.now() + 6 * 3600_000) });
    users[role] = { id: String(u._id), token, name, email };
    actors[role] = { id: String(u._id), role, email, name, timezone: "America/New_York", mustChangePassword: false, sessionId: "seed", doc: u.toObject() } as never;
  }

  const { createEmployer } = await import("../src/lib/employers/service");
  const { createCandidate } = await import("../src/lib/candidates/service");
  const { createBatch } = await import("../src/lib/payroll/batches");
  const { flagEmergency } = await import("../src/lib/payroll/emergency");
  const { createPayment } = await import("../src/lib/payments/service");

  const mgr = actors.compliance_manager;
  const emp1 = await createEmployer(mgr, { legalName: "Acme Staffing LLC", isClientSite: false, contacts: [] });
  const emp2 = await createEmployer(mgr, { legalName: "Globex Consulting Inc", isClientSite: true, contacts: [] });

  const cands: { id: string; code: string; name: string; employerId: string | null; authType: string }[] = [];
  const plan: [string, string, string | null][] = [
    ["Ada Example", "STEM_OPT", emp1],
    ["Ben Sample", "OPT", emp1],
    ["Cara Testcase", "CPT", emp2],
    ["Dan Placeholder", "STEM_OPT", emp2],
    ["Eve Nobody", "none", null],
  ];
  for (const [i, [name, authType, employerId]] of plan.entries()) {
    const c = await createCandidate(mgr, {
      legalName: name,
      email: `e2e${i}@example.test`,
      stage: "active",
      authType,
      ownerId: users.compliance_manager.id,
    } as never);
    const id = String((c as { _id: string })._id);
    if (employerId) await Candidate.updateOne({ _id: id }, { $set: { currentEmployerId: employerId } });
    cands.push({ id, code: String((c as { candidateCode: string }).candidateCode), name, employerId, authType });
  }

  const batch = await createBatch(actors.payroll_preparer, { payPeriod: { start: "2026-11-01", end: "2026-11-15", payDate: "2026-11-20" } } as never);
  const emergency = await flagEmergency(actors.payroll_preparer, {
    candidateId: cands[0].id,
    reason: "E2E emergency payroll fixture",
    requestedPayDate: "2026-12-20",
    ownerId: users.compliance_manager.id,
    priority: "high",
  });
  const payment = await createPayment(actors.finance_operator, {
    candidateId: cands[1].id,
    type: "ria_transfer",
    amount: "250.00",
    currency: "USD",
    reason: "E2E ledger fixture",
  } as never);

  // an invited (not yet accepted) user whose link we know, to test the reusable invite link in a browser
  const inviteToken = randomBytes(24).toString("base64url");
  await User.create({
    name: "Invited Tester", email: "invited.tester@e2e.test", role: "compliance_associate", passwordHash: "x", mustChangePassword: true,
    inviteTokenHash: sha256(inviteToken), inviteExpiresAt: new Date(Date.now() + 7 * 86_400_000), invitedAt: new Date(),
  });

  // a PAID payment and a PROCESSED batch to correct (status set directly: the workflow itself is covered by the DB tests)
  const { Payment } = await import("../src/lib/db/models/payment");
  const { PayrollBatch } = await import("../src/lib/db/models/payroll-batch");
  const { payment: paid } = (await createPayment(actors.finance_operator, { candidateId: cands[2].id, type: "ria_transfer", amount: "480.00", currency: "USD", reason: "E2E paid transfer", invoiceRef: "INV-E2E-1" } as never)) as unknown as { payment: { _id: string } };
  await Payment.collection.updateOne({ _id: paid._id } as never, { $set: { status: "paid", providerName: "ria", providerReference: "RIA-E2E-0001", paidAt: new Date("2026-11-10T12:00:00Z"), paidVia: "manual_evidence" } });
  const processed = await createBatch(actors.payroll_preparer, { payPeriod: { start: "2026-10-01", end: "2026-10-15", payDate: "2026-10-20" } } as never);
  await PayrollBatch.collection.updateOne({ _id: (processed as { _id: string })._id } as never, { $set: { status: "processed", externalRef: "GUSTO-E2E-WRONG", processedAt: new Date("2026-10-20T12:00:00Z"), processedVia: "manual_evidence" } });
  const { createManualTask } = await import("../src/lib/tasks/service");
  const task = await createManualTask(actors.compliance_manager, { candidateId: cands[0].id, title: "E2E follow-up call", dueDate: "2026-12-30", priority: "normal", category: "general" });
  const { uploadDocument } = await import("../src/lib/documents/service");
  const doc = await uploadDocument(actors.compliance_manager, cands[0].id, { fileName: "passport.pdf", data: Buffer.from("%PDF-1.7 e2e fixture"), meta: { type: "passport", expiryDate: "2030-01-01", title: "E2E passport" } as never });

  mkdirSync(".e2e", { recursive: true });
  writeFileSync(
    ".e2e/state.json",
    JSON.stringify({ db: mongoose.connection.name, users, employers: { acme: emp1, globex: emp2 }, candidates: cands, batchId: String((batch as { _id: string })._id), emergencyId: String((emergency as { _id: string })._id), paymentId: String((payment as unknown as { payment: { _id: string } }).payment._id), inviteToken, paidPaymentId: String(paid._id), processedBatchId: String((processed as { _id: string })._id), taskId: String(task._id), documentId: String(doc.id) }, null, 2),
  );
  console.log(`Seeded ${mongoose.connection.name}: ${ROLES.length} users, ${cands.length} candidates, 1 batch, 1 emergency item, 1 payment.`);
  await mongoose.disconnect();
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
