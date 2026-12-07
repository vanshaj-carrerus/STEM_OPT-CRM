import { connectDb } from "@/lib/db/connect";
import { Payment, type IPayment } from "@/lib/db/models/payment";
import { Candidate, type ICandidate } from "@/lib/db/models/candidate";
import { Task, OPEN_TASK_STATUSES, type ITask } from "@/lib/db/models/task";
import { User, type IUser } from "@/lib/db/models/user";
import type { SessionUser } from "@/lib/auth/session";
import { can, canAccessCandidate } from "@/lib/rbac/can";
import { createNotifications } from "@/lib/notifications/service";
import { refreshCandidateNextDue } from "@/lib/tasks/core";
import { todayFor } from "@/lib/immigration/calendar";
import { formatDate } from "@/lib/compliance/dates";
import { formatMinor } from "./money";
import { PAYMENT_TYPE_LABELS, type PaymentStatus } from "./rules";
import { PaymentError } from "./errors";
import {
  DEFAULT_PAYMENT_REMINDER_OFFSETS,
  REMINDER_DONE_STATUSES,
  REMINDER_VOID_STATUSES,
  isReminderEditable,
  offsetsLabel,
  paymentNotice,
  reminderDateError,
} from "./reminder-rules";

/**
 * Payment reminders and lifecycle notifications.
 *
 * A payment with a reminder date owns ONE follow-up Task (kind "payment", refKey `payment-reminder:<id>`). The existing
 * daily reminder job already turns open tasks into in-app + email reminders (at the offsets stored in `meta.reminderOffsets`)
 * and runs the overdue escalation ladder — so this module only keeps the task in step with the payment. Everything here
 * is best-effort: a failure is logged and never blocks the money workflow.
 */

export const paymentReminderRefKey = (paymentId: string) => `payment-reminder:${paymentId}`;
const paymentLink = (id: string) => `/payments/${id}`;

const taskTitle = (p: Pick<IPayment, "type" | "amountMinor" | "currency">) =>
  `Payment due: ${PAYMENT_TYPE_LABELS[p.type] ?? p.type} · ${formatMinor(p.amountMinor, p.currency)}`;

/** Create / re-date / re-open the follow-up task so it mirrors the payment's reminderDate + offsets; remove it when cleared. */
export async function syncPaymentReminder(p: IPayment, actorId?: string | null): Promise<void> {
  try {
    await connectDb();
    const refKey = paymentReminderRefKey(p._id);
    if (!p.reminderDate || !isReminderEditable(p.status)) {
      if (!p.reminderDate) await closePaymentReminder(p, "void", "Payment reminder removed");
      return;
    }
    const offsets = p.reminderOffsets?.length ? p.reminderOffsets : [...DEFAULT_PAYMENT_REMINDER_OFFSETS];
    const fields = {
      title: taskTitle(p),
      description: `Payment ${p._id} — ${p.reason}`,
      dueDate: p.reminderDate,
      meta: { paymentId: p._id, paymentReminder: true, reminderOffsets: offsets },
    };
    const existing = await Task.findOne({ candidateId: p.candidateId, refKey }).lean<ITask>();
    if (!existing) {
      try {
        await Task.create({
          candidateId: p.candidateId, kind: "payment", category: "payments", refKey, ...fields, originalDueDate: p.reminderDate,
          ownerId: p.createdBy, priority: "normal", source: "system", createdBy: actorId ?? p.createdBy,
        });
      } catch (err) {
        if ((err as { code?: number }).code !== 11000) throw err; // a concurrent request created it — fine
      }
    } else if (existing.status !== "completed") {
      const redated = existing.dueDate !== p.reminderDate;
      const reopen = existing.status === "cancelled";
      await Task.updateOne(
        { _id: existing._id },
        {
          $set: { ...fields, ...(reopen ? { status: "open" } : {}), ...(redated ? { originalDueDate: p.reminderDate, escalationLevel: 0 } : {}) },
          ...(reopen ? { $unset: { cancelledReason: 1 } } : {}),
        },
      );
    }
    await refreshCandidateNextDue(p.candidateId);
  } catch (err) {
    console.error("[payments] could not sync payment reminder", err);
  }
}

/** Close the follow-up task: "done" (payment settled) completes it, "void" (cancelled / removed) cancels it. History is kept. */
export async function closePaymentReminder(p: Pick<IPayment, "_id" | "candidateId">, outcome: "done" | "void", reason: string): Promise<void> {
  try {
    await connectDb();
    const filter = { candidateId: p.candidateId, refKey: paymentReminderRefKey(p._id), status: { $in: OPEN_TASK_STATUSES } };
    const res = await Task.updateMany(
      filter,
      outcome === "done"
        ? { $set: { status: "completed", completedAt: new Date(), outcome: reason } }
        : { $set: { status: "cancelled", cancelledReason: reason } },
    );
    if (res.modifiedCount) await refreshCandidateNextDue(p.candidateId);
  } catch (err) {
    console.error("[payments] could not close payment reminder", err);
  }
}

/** Confirmation to the person who set the schedule, so they can see it was accepted. */
export async function notifyReminderScheduled(actorId: string, p: Pick<IPayment, "_id" | "reminderDate" | "reminderOffsets" | "amountMinor" | "currency">): Promise<void> {
  try {
    if (!p.reminderDate) return;
    await createNotifications([actorId], {
      title: "Payment reminder scheduled",
      body: `Reminders for the ${formatMinor(p.amountMinor, p.currency)} payment are set for ${formatDate(p.reminderDate)} (${offsetsLabel(p.reminderOffsets ?? [])}).`,
      link: paymentLink(p._id),
      kind: "reminder",
    });
  } catch (err) {
    console.error("[payments] could not notify reminder scheduled", err);
  }
}

export interface PaymentEventHook {
  paymentId: string;
  kind: string;
  toStatus?: PaymentStatus | null;
  actorId?: string | null;
}

/**
 * Called after every ledger event is appended (the one choke point all transitions go through — UI, API and provider
 * webhooks). Closes the reminder task when the payment settles / is voided, and raises the in-app notice for the step.
 */
export async function onPaymentEvent(e: PaymentEventHook): Promise<void> {
  if (!e.toStatus) return;
  try {
    await connectDb();
    const p = await Payment.findById(e.paymentId).lean<IPayment>();
    if (!p) return;

    if (REMINDER_DONE_STATUSES.includes(e.toStatus)) await closePaymentReminder(p, "done", `Payment ${e.toStatus}`);
    else if (REMINDER_VOID_STATUSES.includes(e.toStatus)) await closePaymentReminder(p, "void", `Payment ${e.toStatus}`);

    const cand = await Candidate.findById(p.candidateId).select("candidateCode legalName ownerId teamMemberIds").lean<ICandidate>();
    if (!cand) return;
    const notice = paymentNotice({
      toStatus: e.toStatus,
      kind: e.kind,
      amountLabel: formatMinor(p.amountMinor, p.currency),
      candidateLabel: `${cand.candidateCode} · ${cand.legalName}`,
      link: paymentLink(p._id),
    });
    if (!notice) return;

    const requesters = [p.createdBy, p.requestedBy].filter((x): x is string => !!x);
    let targets: string[] = [];
    if (notice.audience === "owner_only") targets = cand.ownerId ? [cand.ownerId] : [];
    else if (notice.audience === "involved") targets = [...requesters, ...(cand.ownerId ? [cand.ownerId] : [])];
    else {
      // approvers: active users who may approve AND may see this candidate; never the people who created/requested it (separation of duties)
      const users = await User.find({ active: true }).select("role extraPermissions deniedPermissions teamIds").lean<IUser[]>();
      targets = users
        .map((u) => ({ id: u._id, role: u.role, extraPermissions: u.extraPermissions, deniedPermissions: u.deniedPermissions, teamIds: u.teamIds }))
        .filter((a) => !requesters.includes(a.id) && can(a, "payments.approve") && canAccessCandidate(a, { ownerId: cand.ownerId, teamMemberIds: cand.teamMemberIds }))
        .map((a) => a.id);
    }
    targets = [...new Set(targets)].filter((id) => id !== e.actorId);
    if (!targets.length) return;
    // only active accounts get notified
    const active = await User.find({ _id: { $in: targets }, active: true }).select("_id").lean<{ _id: string }[]>();
    await createNotifications(active.map((u) => u._id), { title: notice.title, body: notice.body, link: notice.link, kind: notice.kind });
  } catch (err) {
    console.error("[payments] could not process payment event notifications", err);
  }
}

/** Create/edit helper: refuse a past date unless it is unchanged from what is already stored. */
export function assertReminderDateAllowed(actor: SessionUser, date: string | null | undefined, previous?: string | null): void {
  if (!date || date === previous) return;
  const msg = reminderDateError(date, todayFor(actor));
  if (msg) throw new PaymentError(msg, 422, "validation", { reminderDate: msg });
}
