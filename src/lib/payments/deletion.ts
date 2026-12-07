import { connectDb } from "@/lib/db/connect";
import { Payment, type IPayment } from "@/lib/db/models/payment";
import { PaymentApproval } from "@/lib/db/models/payment-approval";
import { PaymentEvent } from "@/lib/db/models/payment-event";
import { PaymentReceipt } from "@/lib/db/models/payment-receipt";
import type { SessionUser } from "@/lib/auth/session";
import { audit } from "@/lib/audit";
import { ForbiddenError } from "@/lib/rbac/can";
import { storage } from "@/lib/storage";
import { canOverridePaymentStatus } from "./commands";
import { appendPaymentEvent, auditPayment, clearExceptionTasks, loadPaymentFor } from "./core";
import { PaymentConflictError, PaymentError } from "./errors";
import { closePaymentReminder } from "./reminders";

/** A deleted payment stays visible (and restorable) in "Recently deleted" this long, then the daily job purges it. */
export const DELETED_RETENTION_DAYS = 7;
const DAY_MS = 86_400_000;

const needReason = (reason: string) => {
  if ((reason ?? "").trim().length < 5) throw new PaymentError("A reason is required (at least 5 characters).", 422, "validation", { reason: "Enter a reason" });
};

/** Soft delete: the payment disappears from lists/totals but its record is kept for DELETED_RETENTION_DAYS. */
export async function deletePayment(actor: SessionUser, id: string, reason: string) {
  if (!canOverridePaymentStatus(actor)) throw new ForbiddenError("Only a Super Admin or finance approver can delete a payment.");
  needReason(reason);
  const p = await loadPaymentFor(actor, id);
  const updated = await Payment.findOneAndUpdate(
    { _id: id, status: p.status },
    { $set: { deletedAt: new Date(), deletedBy: actor.id, deleteReason: reason.trim() } },
    { returnDocument: "after" },
  ).setOptions({ includeDeleted: true }).lean<IPayment>();
  if (!updated) throw new PaymentConflictError();
  await appendPaymentEvent({ paymentId: id, candidateId: p.candidateId, kind: "status_change", actorId: actor.id, reason: `Deleted: ${reason.trim()}`, meta: { deleted: true } });
  await auditPayment(actor, "delete", updated, `Payment deleted (kept ${DELETED_RETENTION_DAYS} days, then purged)`, { reason, before: { status: p.status, deleted: false }, after: { deleted: true } });
  // a deleted payment must not keep nagging: close its follow-up tasks
  await clearExceptionTasks(updated, ["failed", "reversed", "mismatch", "returned", "reconcile", "unmatched_callback"], "Payment deleted");
  await closePaymentReminder(updated, "void", "Payment deleted");
  return updated;
}

export async function restorePayment(actor: SessionUser, id: string, reason?: string) {
  if (!canOverridePaymentStatus(actor)) throw new ForbiddenError("Only a Super Admin or finance approver can restore a payment.");
  const p = await loadPaymentFor(actor, id, { includeDeleted: true });
  if (!p.deletedAt) throw new PaymentError("This payment is not deleted.", 409, "illegal_state");
  const updated = await Payment.findOneAndUpdate(
    { _id: id, deletedAt: { $ne: null } },
    { $set: { deletedAt: null, deletedBy: null, deleteReason: null } },
    { returnDocument: "after" },
  ).setOptions({ includeDeleted: true }).lean<IPayment>();
  if (!updated) throw new PaymentConflictError();
  await appendPaymentEvent({ paymentId: id, candidateId: p.candidateId, kind: "status_change", actorId: actor.id, reason: reason?.trim() ? `Restored: ${reason.trim()}` : "Restored from deleted", meta: { restored: true } });
  await auditPayment(actor, "update", updated, "Deleted payment restored", { reason, before: { deleted: true }, after: { deleted: false } });
  return updated;
}

/**
 * Permanently removes payments deleted more than DELETED_RETENTION_DAYS ago, with their timeline, approvals and receipt files.
 * The audit-log entry written when each payment was deleted is NOT touched. Called by the daily job; idempotent.
 */
export async function purgeDeletedPayments(now: Date = new Date()): Promise<number> {
  await connectDb();
  const cutoff = new Date(now.getTime() - DELETED_RETENTION_DAYS * DAY_MS);
  const rows = await Payment.find({ deletedAt: { $ne: null, $lte: cutoff } }).setOptions({ includeDeleted: true }).select("_id candidateId").limit(500).lean<Pick<IPayment, "_id" | "candidateId">[]>();
  let n = 0;
  for (const r of rows) {
    const receipts = await PaymentReceipt.find({ paymentId: r._id }).select("objectKey").lean<{ objectKey: string }[]>();
    for (const f of receipts) await storage().delete(f.objectKey).catch(() => undefined);
    // the models forbid deletes through mongoose on purpose; the purge goes straight to the collections
    await Promise.all([
      PaymentReceipt.collection.deleteMany({ paymentId: r._id }),
      PaymentEvent.collection.deleteMany({ paymentId: r._id }),
      PaymentApproval.collection.deleteMany({ paymentId: r._id }),
    ]);
    await Payment.collection.deleteOne({ _id: r._id as never });
    await audit({ actor: null, action: "delete", entityType: "payment", entityId: r._id, candidateId: r.candidateId, summary: `Deleted payment permanently purged after ${DELETED_RETENTION_DAYS} days`, source: "worker" });
    n++;
  }
  return n;
}
