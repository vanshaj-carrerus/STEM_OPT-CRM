/**
 * Payment reminder rules. DB-free (client components import the choices; the service imports the helpers).
 *
 * A payment may carry a follow-up date plus a custom "days before" schedule. The service turns that into a Task
 * (kind "payment") so the existing daily reminder job delivers in-app + email reminders and the overdue escalation
 * ladder — nothing here sends anything itself.
 */
import { formatDate } from "@/lib/compliance/dates";
import type { PaymentStatus } from "./rules";

/** Offsets offered in the form (days before the reminder date; 0 = on the day). */
export const REMINDER_OFFSET_CHOICES = [30, 14, 7, 3, 1, 0] as const;
/** Used when a reminder date is given but no schedule was chosen. */
export const DEFAULT_PAYMENT_REMINDER_OFFSETS = [7, 3, 1, 0] as const;

export type OffsetParse = { ok: true; offsets: number[] } | { ok: false; error: string };

/** "7, 3,1" → [7,3,1]. Empty → the default schedule. Integers 0..365 only; de-duplicated, most distant first. */
export function parseReminderOffsets(raw: string | undefined | null): OffsetParse {
  const text = (raw ?? "").trim();
  if (!text) return { ok: true, offsets: [...DEFAULT_PAYMENT_REMINDER_OFFSETS] };
  const parts = text.split(/[\s,;]+/).filter(Boolean);
  const nums: number[] = [];
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return { ok: false, error: "Reminder days must be whole numbers like 7, 3, 1, 0" };
    const n = Number(p);
    if (n > 365) return { ok: false, error: "Reminders can be at most 365 days before the date" };
    nums.push(n);
  }
  return { ok: true, offsets: [...new Set(nums)].sort((a, b) => b - a) };
}

/** Statuses after which the reminder is done (money settled) or void (the payment is gone). */
export const REMINDER_DONE_STATUSES: readonly PaymentStatus[] = ["paid", "reconciled"];
export const REMINDER_VOID_STATUSES: readonly PaymentStatus[] = ["cancelled", "reversed"];
/** A reminder can still be set or changed while the payment is in any other status. */
export const isReminderEditable = (status: PaymentStatus) => !REMINDER_DONE_STATUSES.includes(status) && !REMINDER_VOID_STATUSES.includes(status);

export const offsetsLabel = (offsets: readonly number[]) =>
  offsets.length ? offsets.map((o) => (o === 0 ? "on the day" : `${o}d before`)).join(", ") : "default schedule";

/** A reminder date must not be in the past when it is being set or moved (caller passes "today"). */
export function reminderDateError(date: string | null | undefined, today: string): string | null {
  if (!date) return null;
  return date < today ? `Reminder date ${formatDate(date)} is in the past` : null;
}

/* ---------------------------- in-app notifications ---------------------------- */

export interface PaymentNoticeInput {
  toStatus: PaymentStatus;
  kind: string;
  amountLabel: string; // e.g. "USD 1,250.00"
  candidateLabel: string; // e.g. "C-0042 · Jane Doe"
  link: string;
}

export interface PaymentNotice {
  title: string;
  body: string;
  link: string;
  kind: "reminder" | "escalation" | "assignment" | "system";
  /** involved = creator/requester/candidate owner; approvers = users who can approve; owner_only = candidate owner. */
  audience: "involved" | "approvers" | "owner_only";
}

/** Maps a payment lifecycle step to the in-app notice for it (null = nothing worth notifying). */
export function paymentNotice(i: PaymentNoticeInput): PaymentNotice | null {
  const what = `${i.amountLabel} payment for ${i.candidateLabel}`;
  const n = (title: string, body: string, kind: PaymentNotice["kind"], audience: PaymentNotice["audience"]): PaymentNotice => ({ title, body, link: i.link, kind, audience });
  switch (i.toStatus) {
    case "draft":
      if (i.kind === "created") return n("Payment drafted", `A ${what} was drafted.`, "system", "owner_only");
      if (i.kind === "rejected") return n("Payment sent back", `The ${what} was sent back to Draft by an approver.`, "assignment", "involved");
      return null;
    case "awaiting_approval":
      return n("Payment awaiting your approval", `A ${what} needs approval.`, "assignment", "approvers");
    case "approved":
      return n("Payment approved", `The ${what} is approved and ready to be initiated in the provider/bank channel.`, "system", "involved");
    case "submitted":
      return n("Payment initiated", `The ${what} was recorded as submitted to the provider/bank.`, "system", "involved");
    case "processing":
      return n("Payment processing", `The ${what} is being processed.`, "system", "involved");
    case "paid":
      return n("Payment paid", `The ${what} was marked paid. Reconcile it against the statement.`, "system", "involved");
    case "reconciled":
      return n("Payment reconciled", `The ${what} was reconciled.`, "system", "involved");
    case "failed":
      return n("Payment failed", `The ${what} failed. Review it and re-issue or cancel.`, "escalation", "involved");
    case "reversed":
      return n("Payment reversed", `The ${what} was reversed. Review required.`, "escalation", "involved");
    case "cancelled":
      return n("Payment cancelled", `The ${what} was cancelled.`, "system", "involved");
    default:
      return null;
  }
}
