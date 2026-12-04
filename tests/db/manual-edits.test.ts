import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearCollections, startTestDb, stopTestDb } from "../helpers/db";
import type { SessionUser } from "@/lib/auth/session";

/**
 * Manual correction with history: nobody should have to depend on automation or a re-do to fix a mistake. Against a
 * SCRATCH database with SYNTHETIC data. Each correction needs a reason, keeps before/after, and never reaches the
 * things that must stay locked (money, payee, processed amounts, verification of changed evidence).
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
const user = (id: string, role: SessionUser["role"], extra: Record<string, unknown> = {}) =>
  ({ id, role, email: `${id}@x.test`, name: id, timezone: "America/New_York", mustChangePassword: false, sessionId: "s", ...extra }) as unknown as SessionUser;
const pdf = (s: string) => Buffer.from(`%PDF-1.7 ${s}`);

let M: Record<string, any>;
beforeAll(async () => {
  process.env.DOCS_DIR = mkdtempSync(join(tmpdir(), "crm-manual-"));
  await startTestDb();
  M = {
    Candidate: (await import("@/lib/db/models/candidate")).Candidate,
    Payment: (await import("@/lib/db/models/payment")).Payment,
    PaymentEvent: (await import("@/lib/db/models/payment-event")).PaymentEvent,
    Batch: (await import("@/lib/db/models/payroll-batch")).PayrollBatch,
    SyncLog: (await import("@/lib/db/models/payroll-sync-log")).PayrollSyncLog,
    Task: (await import("@/lib/db/models/task")).Task,
    Doc: (await import("@/lib/db/models/document")).DocumentModel,
    Audit: (await import("@/lib/db/models/audit")).AuditEvent,
    Unemp: (await import("@/lib/db/models/immigration-extra")).UnemploymentPeriod,
  };
});
afterAll(stopTestDb);
beforeEach(clearCollections);

let n = 0;
const candidate = (over: Record<string, unknown> = {}) => {
  n++;
  return M.Candidate.create({ candidateCode: `CND-ME-${n}`, legalName: `Manual Person ${n}`, email: `me${n}@x.test`, emailLower: `me${n}@x.test`, authType: "OPT", ownerId: "mgr", ...over });
};
const mgr = user("mgr", "compliance_manager");
const audits = (entityType: string, entityId: string) => M.Audit.find({ entityType, entityId }).sort({ createdAt: 1 }).lean();

/* ================================== payments ================================== */
describe("payments: correct details after approval, money stays locked", () => {
  const op = user("op", "finance_operator");
  async function payment(status: string, over: Record<string, unknown> = {}) {
    const svc = await import("@/lib/payments/service");
    const c = await candidate();
    const { payment } = await svc.createPayment(op, { candidateId: c._id, type: "ria_transfer", amount: "250.00", currency: "USD", reason: "March stipend", invoiceRef: "INV-1" } as never);
    // move it to a later status directly (raw collection: skips the workflow, which is tested elsewhere)
    await M.Payment.collection.updateOne({ _id: payment._id }, { $set: { status, providerName: "ria", providerReference: "RIA-OLD-0001", paidAt: new Date("2026-03-02T12:00:00Z"), ...over } });
    return payment._id as string;
  }

  it("fixes a mistyped reference, paid date, purpose and invoice — with reason, field-level history and an audit row", async () => {
    const { amendPayment } = await import("@/lib/payments/amend");
    const id = await payment("paid");
    await amendPayment(op, id, { changeReason: "Typo in the Ria transfer ID", providerReference: "RIA-FIXED-0002", paidAt: "2026-03-03", reason: "March stipend (corrected)", invoiceRef: "INV-2" });
    const p = await M.Payment.findById(id).lean();
    expect(p).toMatchObject({ providerReference: "RIA-FIXED-0002", reason: "March stipend (corrected)", invoiceRef: "INV-2", amendmentCount: 1, lastAmendedBy: "op" });
    expect(p.paidAt.toISOString().slice(0, 10)).toBe("2026-03-03");
    expect(p).toMatchObject({ amountMinor: 25000, currency: "USD", status: "paid" }); // money untouched
    const ev = await M.PaymentEvent.findOne({ paymentId: id, kind: "edited" }).lean();
    expect(ev.reason).toBe("Typo in the Ria transfer ID");
    expect(ev.meta.changes.providerReference).toEqual({ from: "RIA-OLD-0001", to: "RIA-FIXED-0002" });
    expect(ev.meta.changes.invoiceRef).toEqual({ from: "INV-1", to: "INV-2" });
    expect(JSON.stringify(ev)).not.toMatch(/recipientDestination/);
    const a = (await audits("payment", id)).find((r: any) => r.reason === "Typo in the Ria transfer ID");
    expect(a).toMatchObject({ action: "update", actorId: "op" });
    expect(a.before.providerReference).toBe("RIA-OLD-0001");
    expect(a.after.providerReference).toBe("RIA-FIXED-0002");
  });

  it("works on a reconciled payment too, and a second correction is a second history entry", async () => {
    const { amendPayment } = await import("@/lib/payments/amend");
    const id = await payment("reconciled");
    await amendPayment(op, id, { changeReason: "first fix", invoiceRef: "INV-9" });
    await amendPayment(op, id, { changeReason: "second fix", invoiceRef: "INV-10" });
    expect((await M.Payment.findById(id).lean()).amendmentCount).toBe(2);
    expect(await M.PaymentEvent.countDocuments({ paymentId: id, kind: "edited" })).toBe(2);
  });

  it("needs a reason, a real change, a valid reference, and refuses duplicates, drafts and cancelled payments", async () => {
    const { amendPayment } = await import("@/lib/payments/amend");
    const id = await payment("paid");
    await expect(amendPayment(op, id, { changeReason: "x", invoiceRef: "A" } as never)).rejects.toThrow(/at least 5/);
    await expect(amendPayment(op, id, { changeReason: "no actual change", invoiceRef: "INV-1" })).rejects.toThrow(/Nothing was changed/);
    await expect(amendPayment(op, id, { changeReason: "bad reference", providerReference: "ab" })).rejects.toMatchObject({ fieldErrors: { providerReference: expect.stringMatching(/Reference must be/) } });
    await expect(amendPayment(op, id, { changeReason: "future date", paidAt: "2999-01-01" })).rejects.toMatchObject({ fieldErrors: { paidAt: expect.stringMatching(/future/) } });
    await expect(amendPayment(op, id, { changeReason: "end before start", payPeriodStart: "2026-03-10", payPeriodEnd: "2026-03-01" })).rejects.toThrow(/Please correct/);
    const other = await payment("paid", { providerReference: "RIA-OTHER-0003" });
    await expect(amendPayment(op, id, { changeReason: "dup reference", providerReference: "RIA-OTHER-0003" })).rejects.toMatchObject({ code: "duplicate_reference" });
    void other;
    const draft = await payment("draft", { providerName: null, providerReference: null, paidAt: null });
    await expect(amendPayment(op, draft, { changeReason: "still a draft", invoiceRef: "Z" })).rejects.toMatchObject({ code: "use_edit" });
    const cancelled = await payment("cancelled", { providerReference: "RIA-CANCEL-0004" });
    await expect(amendPayment(op, cancelled, { changeReason: "closed record", invoiceRef: "Z" })).rejects.toMatchObject({ code: "illegal_state" });
    expect((await M.Payment.findById(id).lean()).amendmentCount ?? 0).toBe(0); // none of the refusals changed anything
  });

  it("the paid date can only be corrected on a payment that was actually paid", async () => {
    const { amendPayment } = await import("@/lib/payments/amend");
    const id = await payment("submitted", { paidAt: null });
    await expect(amendPayment(op, id, { changeReason: "not paid yet", paidAt: "2026-03-03" })).rejects.toThrow(/Please correct/);
  });

  it("the database still blocks any other route to money or descriptive fields", async () => {
    const id = await payment("paid");
    await expect(M.Payment.updateOne({ _id: id, status: "paid" }, { $set: { amountMinor: 1 } })).rejects.toThrow(/frozen/);
    await expect(M.Payment.updateOne({ _id: id, status: "paid" }, { $set: { reason: "silent edit" } })).rejects.toThrow(/frozen/); // no amendment stamp → refused
    await expect(M.Payment.updateOne({ _id: id, status: "paid" }, { $set: { recipientName: "Someone Else", lastAmendedAt: new Date() } })).rejects.toThrow(/frozen/); // payee is never amendable
    await expect(M.Payment.deleteOne({ _id: id })).rejects.toThrow(/never deleted/);
  });

  it("only people who work payments may amend", async () => {
    const { amendPayment } = await import("@/lib/payments/amend");
    const id = await payment("paid");
    await expect(amendPayment(user("aud", "auditor"), id, { changeReason: "audit tweak", invoiceRef: "Q" })).rejects.toThrow(/permission/i);
  });
});

/* ============================== payroll batch details ============================== */
describe("payroll: edit batch details by hand, at any stage, with history", () => {
  const prep = user("prep", "payroll_preparer");
  const appr = user("appr", "payroll_approver");
  async function batch(status = "draft", over: Record<string, unknown> = {}) {
    const { createBatch } = await import("@/lib/payroll/batches");
    const b = await createBatch(prep, { payPeriod: { start: "2026-11-01", end: "2026-11-15", payDate: "2026-11-20" }, companyRef: "CO-1", notes: "first notes" } as never);
    if (status !== "draft" || Object.keys(over).length) await M.Batch.collection.updateOne({ _id: b._id }, { $set: { status, ...over } });
    return b._id as string;
  }

  it("a draft's pay period, company and notes can be corrected; the version moves and the audit keeps before/after", async () => {
    const { updateBatchDetails } = await import("@/lib/payroll/batches");
    const id = await batch();
    const before = await M.Batch.findById(id).lean();
    await updateBatchDetails(prep, id, { payPeriodStart: "2026-11-02", payPeriodEnd: "2026-11-16", payDate: "2026-11-21", companyRef: "CO-2", notes: "fixed dates" });
    const b = await M.Batch.findById(id).lean();
    expect(b.payPeriod).toEqual({ start: "2026-11-02", end: "2026-11-16", payDate: "2026-11-21" });
    expect(b).toMatchObject({ companyRef: "CO-2", notes: "fixed dates" });
    expect(b.version).toBe(before.version + 1);
    const a = (await audits("payroll_batch", id)).find((r: any) => /Edited batch details/.test(r.summary));
    expect(a.after.payPeriod).toContain("2026-11-16");
    expect(a.before.companyRef).toBe("CO-1");
    expect(await M.SyncLog.countDocuments({ batchId: id, message: /corrected by hand/ })).toBe(1);
  });

  it("changing the period of an APPROVED batch needs a reason, voids the approval and keeps the editor from approving", async () => {
    const { updateBatchDetails } = await import("@/lib/payroll/batches");
    const id = await batch("approved", { approvedBy: "appr", approvedAt: new Date(), approvedVersion: 0 });
    await expect(updateBatchDetails(prep, id, { payDate: "2026-11-22" })).rejects.toThrow(/at least 5/);
    await updateBatchDetails(prep, id, { payDate: "2026-11-22", changeReason: "pay date moved by Gusto" });
    const b = await M.Batch.findById(id).lean();
    expect(b.status).toBe("needs_review");
    expect(b.approvedBy).toBeNull();
    expect(b.editorIds).toContain("prep");
  });

  it("after Processed the period is locked, but the Gusto payroll ID, statement ref and notes can still be corrected with a reason", async () => {
    const { updateBatchDetails } = await import("@/lib/payroll/batches");
    const id = await batch("processed", { externalRef: "GUSTO-WRONG-1", processedAt: new Date() });
    await expect(updateBatchDetails(prep, id, { payDate: "2026-12-01", changeReason: "trying to move it" })).rejects.toMatchObject({ code: "not_editable" });
    await expect(updateBatchDetails(prep, id, { externalRef: "GUSTO-RIGHT-1" })).rejects.toMatchObject({ code: "reason_required" });
    await updateBatchDetails(appr, id, { externalRef: "GUSTO-RIGHT-1", payStatementRef: "STMT-77", notes: "ID corrected", changeReason: "mistyped the payroll ID" });
    const b = await M.Batch.findById(id).lean();
    expect(b).toMatchObject({ externalRef: "GUSTO-RIGHT-1", payStatementRef: "STMT-77", status: "processed" });
    expect(b.payPeriod.payDate).toBe("2026-11-20"); // unchanged
    const a = (await audits("payroll_batch", id)).find((r: any) => r.reason === "mistyped the payroll ID");
    expect(a.before.externalRef).toBe("GUSTO-WRONG-1");
    expect(JSON.stringify(a)).not.toMatch(/Cents|gross|net/i); // never amounts in history
  });

  it("refuses a Gusto payroll ID already used by another batch, a reversed period, a voided batch and a no-op", async () => {
    const { updateBatchDetails } = await import("@/lib/payroll/batches");
    const a = await batch("processed", { externalRef: "GUSTO-A" });
    const b = await batch("processed", { externalRef: "GUSTO-B" });
    await expect(updateBatchDetails(prep, b, { externalRef: "GUSTO-A", changeReason: "duplicate id" })).rejects.toMatchObject({ code: "duplicate_external_ref" });
    const d = await batch();
    await expect(updateBatchDetails(prep, d, { payPeriodStart: "2026-11-20", payPeriodEnd: "2026-11-01" })).rejects.toThrow(/cannot be before/);
    await expect(updateBatchDetails(prep, d, { notes: "first notes" })).rejects.toThrow(/Nothing was changed/);
    const v = await batch("voided");
    await expect(updateBatchDetails(prep, v, { notes: "x", changeReason: "closed record" })).rejects.toMatchObject({ code: "not_editable" });
    void a;
  });

  it("people without payroll roles cannot edit", async () => {
    const { updateBatchDetails } = await import("@/lib/payroll/batches");
    const id = await batch();
    await expect(updateBatchDetails(user("c", "compliance_associate"), id, { notes: "nope" })).rejects.toThrow(/permission/i);
  });
});

/* ===================================== tasks ===================================== */
describe("tasks: edit and reschedule by hand", () => {
  const T = () => import("@/lib/tasks/service");
  async function task(over: Record<string, unknown> = {}) {
    const c = await candidate();
    return M.Task.create({ candidateId: c._id, kind: "manual", category: "general", title: "Call the employer", dueDate: "2026-12-10", originalDueDate: "2026-12-10", status: "open", source: "manual", priority: "normal", ...over });
  }

  it("a manual task's title, details and priority can be changed; the history is on the task and in the audit log", async () => {
    const { editTask } = await T();
    const t = await task();
    const saved = await editTask(mgr, t._id, { title: "Call the employer HR", description: "Ask about hours", priority: "high", reason: "scope grew" });
    expect(saved).toMatchObject({ title: "Call the employer HR", description: "Ask about hours", priority: "high" });
    expect(saved.notes.at(-1)!.text).toMatch(/Edited title, description, priority — scope grew/);
    const a = (await audits("task", t._id)).at(-1);
    expect(a.before.title).toBe("Call the employer");
    expect(a.reason).toBe("scope grew");
  });

  it("a system task keeps its title (it comes from verified dates) but its details and priority can change", async () => {
    const { editTask } = await T();
    const t = await task({ kind: "milestone", category: "immigration", source: "system", refKey: "milestone:x:2026-01-01", title: "6-month STEM OPT validation" });
    await expect(editTask(mgr, t._id, { title: "Renamed" })).rejects.toThrow(/cannot be changed/);
    const saved = await editTask(mgr, t._id, { priority: "urgent", description: "DSO portal opens Monday" });
    expect(saved).toMatchObject({ priority: "urgent", title: "6-month STEM OPT validation" });
  });

  it("reschedules EARLIER or later with a reason, keeping the original date and every move; closed tasks are refused", async () => {
    const { rescheduleTask } = await T();
    const t = await task();
    await expect(rescheduleTask(mgr, t._id, { newDueDate: "2026-12-05", reason: "x" })).rejects.toThrow(/at least 5/);
    await expect(rescheduleTask(mgr, t._id, { newDueDate: "2026-12-10", reason: "same date again" })).rejects.toThrow(/already the due date/);
    await rescheduleTask(mgr, t._id, { newDueDate: "2026-12-05", reason: "employer needs it sooner" });
    const later = await rescheduleTask(mgr, t._id, { newDueDate: "2026-12-20", reason: "employer asked for more time" });
    expect(later.dueDate).toBe("2026-12-20");
    expect(later.originalDueDate).toBe("2026-12-10");
    expect(later.snoozes.map((s: any) => [s.from, s.to])).toEqual([["2026-12-10", "2026-12-05"], ["2026-12-05", "2026-12-20"]]);
    await M.Task.updateOne({ _id: t._id }, { $set: { status: "completed" } });
    await expect(rescheduleTask(mgr, t._id, { newDueDate: "2026-12-25", reason: "too late now" })).rejects.toThrow(/open tasks/);
    await expect(( await T()).editTask(mgr, t._id, { priority: "low" })).rejects.toThrow(/history/);
  });

  it("a regenerated schedule respects a date a person set (a rescheduled system task counts as moved)", async () => {
    const { planMilestones } = await import("@/lib/immigration/milestone-plan");
    const plan = planMilestones([{ refKey: "milestone:a:2026-01-01", status: "open", dueDate: "2026-12-05", snoozeCount: 1 }], [{ refKey: "milestone:a:2026-01-01", dueDate: "2026-12-10" } as never]);
    expect(plan.update).toEqual([]);
    expect(plan.keep).toContain("milestone:a:2026-01-01");
  });
});

/* ==================================== documents ==================================== */
describe("documents: correct details without re-uploading", () => {
  async function doc(type = "passport", verified = false) {
    const D = await import("@/lib/documents/service");
    const c = await candidate();
    const d = await D.uploadDocument(mgr, c._id, { fileName: "p.pdf", data: pdf(`d${++n}`), meta: { type, issueDate: "2025-01-01", expiryDate: "2030-01-01", title: "Old title" } as never });
    if (verified) await M.Doc.updateOne({ _id: d.id }, { $set: { verification: "verified", reviewerId: "rev", reviewedAt: new Date() } });
    return { id: d.id as string, candidateId: c._id as string };
  }

  it("fixes a wrong expiry date and title with a reason; the file and its hash are untouched; history has before/after", async () => {
    const { updateDocumentDetails } = await import("@/lib/documents/service");
    const { id } = await doc("passport", true);
    const sha = (await M.Doc.findById(id).lean()).sha256;
    await expect(updateDocumentDetails(mgr, id, { reason: "x", expiryDate: "2031-01-01" })).rejects.toThrow(/at least 5/);
    await updateDocumentDetails(mgr, id, { reason: "read the wrong line", expiryDate: "2031-06-30", title: "Passport (renewed)" });
    const d = await M.Doc.findById(id).lean();
    expect(d).toMatchObject({ expiryDate: "2031-06-30", title: "Passport (renewed)", sha256: sha, verification: "verified" }); // same file, still verified
    const a = (await audits("document", id)).at(-1);
    expect(a.reason).toBe("read the wrong line");
    expect(a.before.expiryDate).toBe("2030-01-01");
    expect(a.after.expiryDate).toBe("2031-06-30");
  });

  it("can remove an expiry date, and refuses an expiry before the issue date or a no-op", async () => {
    const { updateDocumentDetails } = await import("@/lib/documents/service");
    const { id } = await doc();
    await expect(updateDocumentDetails(mgr, id, { reason: "bad dates!", expiryDate: "2024-01-01" })).rejects.toThrow(/on or after the issue date/);
    await expect(updateDocumentDetails(mgr, id, { reason: "no change at all" })).rejects.toThrow(/Nothing was changed/);
    await updateDocumentDetails(mgr, id, { reason: "does not expire", clearExpiry: true });
    expect((await M.Doc.findById(id).lean()).expiryDate).toBeUndefined();
  });

  it("re-classifying a VERIFIED document sends it back to review (it must not satisfy a checklist item nobody verified it for)", async () => {
    const { updateDocumentDetails } = await import("@/lib/documents/service");
    const { id } = await doc("passport", true);
    await updateDocumentDetails(mgr, id, { reason: "filed under the wrong type", type: "i20" });
    const d = await M.Doc.findById(id).lean();
    expect(d).toMatchObject({ type: "i20", category: "immigration", verification: "pending_review", reviewerId: null });
  });

  it("payroll/tax documents can never be re-classified into or out of the restricted types", async () => {
    const { updateDocumentDetails } = await import("@/lib/documents/service");
    const { id } = await doc("passport");
    await expect(updateDocumentDetails(mgr, id, { reason: "try to hide it", type: "w4" })).rejects.toThrow(/cannot be re-classified/);
  });

  it("roles without upload/verify rights, and users without access to the candidate, cannot edit", async () => {
    const { updateDocumentDetails } = await import("@/lib/documents/service");
    const { id } = await doc();
    await expect(updateDocumentDetails(user("aud", "auditor"), id, { reason: "audit tweak!", title: "x" })).rejects.toThrow(/permission/i);
    await expect(updateDocumentDetails(user("assoc", "compliance_associate"), id, { reason: "not my candidate", title: "x" })).rejects.toThrow(/not found/i);
  });
});

/* ============================ unemployment periods ============================ */
describe("unemployment periods: correct instead of delete-and-retype", () => {
  const svc = () => import("@/lib/immigration/unemployment-service");
  it("edits dates/notes with a reason; a non-verifier's edit makes it unverified, a verifier's edit re-verifies it", async () => {
    const { addUnemployment, editUnemployment } = await svc();
    const c = await candidate();
    const assoc = user("mgr", "compliance_associate"); // owns the candidate; can edit but not verify
    await addUnemployment(mgr, c._id, { startDate: "2026-01-01", endDate: "2026-01-10" } as never);
    const row = await M.Unemp.findOne({ candidateId: c._id }).lean();
    expect(row.verifiedBy).toBe("mgr");
    await expect(editUnemployment(assoc, c._id, row._id, { startDate: "2026-01-02", endDate: "2026-01-10", reason: "" } as never)).rejects.toThrow(/Say why/);
    await expect(editUnemployment(assoc, c._id, row._id, { startDate: "2026-01-01", endDate: "2026-01-10", reason: "same values" } as never)).rejects.toThrow(/Nothing was changed/);
    await editUnemployment(assoc, c._id, row._id, { startDate: "2026-01-02", endDate: "2026-01-12", notes: "per employer letter", reason: "dates were off by a day" } as never);
    let r = await M.Unemp.findById(row._id).lean();
    expect(r).toMatchObject({ startDate: "2026-01-02", endDate: "2026-01-12", notes: "per employer letter", verifiedBy: null });
    await editUnemployment(mgr, c._id, row._id, { startDate: "2026-01-02", endDate: "2026-01-14", reason: "end date confirmed later" } as never);
    r = await M.Unemp.findById(row._id).lean();
    expect(r.verifiedBy).toBe("mgr");
    const log = await audits("unemployment_period", row._id);
    expect(log.filter((a: any) => a.reason).map((a: any) => a.reason)).toEqual(["dates were off by a day", "end date confirmed later"]);
  });
});
