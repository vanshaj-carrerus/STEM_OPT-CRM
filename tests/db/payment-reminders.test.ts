import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearCollections, startTestDb, stopTestDb } from "../helpers/db";
import type { SessionUser } from "@/lib/auth/session";

/** Needs a reachable MongoDB replica set: RUN_DB_TESTS=1 npm test */
let docsDir: string;
beforeAll(async () => {
  docsDir = mkdtempSync(join(tmpdir(), "crm-payrem-"));
  process.env.DOCS_DIR = docsDir;
  await startTestDb();
});
afterAll(async () => {
  await stopTestDb();
  rmSync(docsDir, { recursive: true, force: true });
});
beforeEach(clearCollections);

const actor = (role: "finance_operator" | "finance_approver", id: string) =>
  ({ id, role, email: `${id}@x.test`, name: id, timezone: "UTC", mustChangePassword: false, sessionId: "s", doc: {} }) as unknown as SessionUser;

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function seed() {
  const { Candidate } = await import("@/lib/db/models/candidate");
  const { User } = await import("@/lib/db/models/user");
  await User.create([
    { _id: "op1", name: "Op", email: "op1@x.test", passwordHash: "x", role: "finance_operator" },
    { _id: "ap1", name: "Ap", email: "ap1@x.test", passwordHash: "x", role: "finance_approver" },
    { _id: "own1", name: "Owner", email: "own1@x.test", passwordHash: "x", role: "compliance_associate" },
  ] as never);
  const c = await Candidate.create({ candidateCode: "CND-R1", legalName: "Rem Candidate", email: "r@x.test", emailLower: "r@x.test", ownerId: "own1" });
  return c._id as string;
}

const input = (candidateId: string, over: Record<string, unknown> = {}) => ({
  candidateId, type: "ria_transfer" as const, amount: "100.00", currency: "USD", reason: "Payroll remittance",
  recipientName: "Rec Name", recipientDestination: "****1234", ...over,
});

describe("payment reminder task", () => {
  it("creating a payment with a reminder date creates ONE follow-up task with the custom schedule, and a confirmation notice", async () => {
    const { paymentInputSchema } = await import("@/lib/payments/schema");
    const svc = await import("@/lib/payments/service");
    const { Task } = await import("@/lib/db/models/task");
    const { Notification } = await import("@/lib/db/models/notification");
    const cid = await seed();
    const date = inDays(10);
    const { payment } = await svc.createPayment(actor("finance_operator", "op1"), paymentInputSchema.parse(input(cid, { reminderDate: date, reminderOffsets: "7,1" })));
    expect(payment.reminderDate).toBe(date);
    expect(payment.reminderOffsets).toEqual([7, 1]);

    const tasks = await Task.find({ candidateId: cid, kind: "payment" }).lean<{ refKey: string; dueDate: string; ownerId: string; meta: { reminderOffsets: number[]; paymentId: string } }[]>();
    expect(tasks).toHaveLength(1);
    expect(tasks[0].refKey).toBe(`payment-reminder:${payment._id}`);
    expect(tasks[0].dueDate).toBe(date);
    expect(tasks[0].ownerId).toBe("op1");
    expect(tasks[0].meta.reminderOffsets).toEqual([7, 1]);

    // creator gets the "reminder scheduled" confirmation; the candidate owner hears a draft was created
    expect(await Notification.countDocuments({ userId: "op1", title: "Payment reminder scheduled" })).toBe(1);
    expect(await Notification.countDocuments({ userId: "own1", title: "Payment drafted" })).toBe(1);
  });

  it("no reminder date → no task (existing behaviour unchanged)", async () => {
    const { paymentInputSchema } = await import("@/lib/payments/schema");
    const svc = await import("@/lib/payments/service");
    const { Task } = await import("@/lib/db/models/task");
    const cid = await seed();
    await svc.createPayment(actor("finance_operator", "op1"), paymentInputSchema.parse(input(cid)));
    expect(await Task.countDocuments({ candidateId: cid, kind: "payment" })).toBe(0);
  });

  it("a past reminder date is refused", async () => {
    const { paymentInputSchema } = await import("@/lib/payments/schema");
    const svc = await import("@/lib/payments/service");
    const cid = await seed();
    await expect(svc.createPayment(actor("finance_operator", "op1"), paymentInputSchema.parse(input(cid, { reminderDate: inDays(-3) })))).rejects.toThrow(/in the past/);
  });

  it("can be moved and cleared later; moving re-dates the same task, clearing cancels it, setting again re-opens it", async () => {
    const { paymentInputSchema } = await import("@/lib/payments/schema");
    const svc = await import("@/lib/payments/service");
    const { Task } = await import("@/lib/db/models/task");
    const cid = await seed();
    const op = actor("finance_operator", "op1");
    const { payment } = await svc.createPayment(op, paymentInputSchema.parse(input(cid, { reminderDate: inDays(10) })));

    await svc.setPaymentReminder(op, payment._id, { reminderDate: inDays(20), reminderOffsets: "14,0" });
    let t = await Task.findOne({ candidateId: cid, kind: "payment" }).lean<{ dueDate: string; status: string; meta: { reminderOffsets: number[] } }>();
    expect(await Task.countDocuments({ candidateId: cid, kind: "payment" })).toBe(1);
    expect(t!.dueDate).toBe(inDays(20));
    expect(t!.meta.reminderOffsets).toEqual([14, 0]);

    await svc.setPaymentReminder(op, payment._id, { reminderDate: null });
    t = await Task.findOne({ candidateId: cid, kind: "payment" }).lean<{ dueDate: string; status: string; meta: { reminderOffsets: number[] } }>();
    expect(t!.status).toBe("cancelled");

    await svc.setPaymentReminder(op, payment._id, { reminderDate: inDays(5), reminderOffsets: "" });
    t = await Task.findOne({ candidateId: cid, kind: "payment" }).lean<{ dueDate: string; status: string; meta: { reminderOffsets: number[] } }>();
    expect(t!.status).toBe("open");
    expect(t!.meta.reminderOffsets).toEqual([7, 3, 1, 0]);
  });

  it("cancelling the payment cancels the reminder; approvers are notified when approval is needed (never the requester)", async () => {
    const { paymentInputSchema } = await import("@/lib/payments/schema");
    const svc = await import("@/lib/payments/service");
    const { Task } = await import("@/lib/db/models/task");
    const { Notification } = await import("@/lib/db/models/notification");
    const cid = await seed();
    const op = actor("finance_operator", "op1");
    const { payment } = await svc.createPayment(op, paymentInputSchema.parse(input(cid, { reminderDate: inDays(10) })));
    await svc.submitForApproval(op, payment._id);
    expect(await Notification.countDocuments({ userId: "ap1", title: "Payment awaiting your approval" })).toBe(1);
    expect(await Notification.countDocuments({ userId: "op1", title: "Payment awaiting your approval" })).toBe(0);

    await svc.cancelPayment(op, payment._id, "No longer needed");
    const t = await Task.findOne({ candidateId: cid, kind: "payment" }).lean<{ status: string }>();
    expect(t!.status).toBe("cancelled");
    // settled/voided payments can no longer take a reminder
    await expect(svc.setPaymentReminder(op, payment._id, { reminderDate: inDays(3) })).rejects.toThrow(/settled or voided/);
  });
});
