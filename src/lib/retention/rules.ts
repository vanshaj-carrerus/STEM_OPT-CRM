import type { DocumentCategory } from "@/lib/documents/types";

/**
 * PURE retention rules (long spec §7 / §14 / §18). Nothing here touches the database.
 *
 *  - The retention period is configured per record type in Admin → Settings (never one hard-coded period).
 *  - `years = 0` means "policy not defined yet — do not delete".
 *  - A legal hold always wins over the retention policy.
 *  - Payroll and payment LEDGER records are never disposed of (spec §18: reverse/correct with a linked adjustment).
 *    Only uploaded documents can be disposed of, and only after counsel-approved retention has elapsed.
 */

export const CLOSED_STAGES = ["offboarded", "archived"] as const;
export const isClosedStage = (s: string | null | undefined) => (CLOSED_STAGES as readonly string[]).includes(s ?? "");

/** Which policy key governs an uploaded document. */
export function documentRecordType(category: DocumentCategory | string): "payroll_records" | "immigration_documents" {
  return category === "payroll_tax" ? "payroll_records" : "immigration_documents";
}

export const RECORD_TYPE_LABELS: Record<string, string> = {
  payroll_records: "Payroll records & pay statements (uploaded documents)",
  wage_computation: "Wage-computation records",
  immigration_documents: "Immigration, employment & education documents",
};

/** Record types that are NEVER disposed of by this system, whatever the policy says. */
export const NEVER_DISPOSED = [
  { key: "payroll_ledger", label: "Payroll batches, items and reconciliation history", why: "Completed payroll events are reversed/corrected with linked adjustments, never deleted." },
  { key: "payment_ledger", label: "Ria / wire payment ledger and its events", why: "Payment records are immutable; corrections are linked ledger events." },
  { key: "audit_log", label: "Audit log", why: "Append-only; updates and deletes are rejected by the database layer." },
] as const;

export type RetentionStatus = "eligible" | "within_retention" | "no_policy" | "not_closed" | "legal_hold" | "already_purged";

export const RETENTION_STATUS_LABELS: Record<RetentionStatus, string> = {
  eligible: "Eligible for disposition",
  within_retention: "Within retention period",
  no_policy: "No retention period defined",
  not_closed: "Candidate still open",
  legal_hold: "Under legal hold",
  already_purged: "Already disposed",
};

export interface RetentionInput {
  /** Years from the policy table; 0 / undefined = not defined. */
  policyYears: number | undefined;
  /** When the candidate was closed (offboarded/archived); null = still open. */
  closedAt: Date | null | undefined;
  onHold: boolean;
  purged: boolean;
  now?: Date;
}

export interface RetentionDecision {
  status: RetentionStatus;
  /** Date-only (UTC) the record becomes eligible, when known. */
  eligibleOn?: string;
}

export function addYearsUtc(d: Date, years: number): Date {
  const out = new Date(d.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCFullYear(out.getUTCFullYear() + years);
  // clamp 29 Feb → 28 Feb on non-leap years instead of rolling into March
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

/** Order matters: a hold or an already-disposed record is reported before anything else. */
export function evaluateRetention(i: RetentionInput): RetentionDecision {
  if (i.purged) return { status: "already_purged" };
  if (i.onHold) return { status: "legal_hold" };
  if (!i.closedAt) return { status: "not_closed" };
  if (!i.policyYears || i.policyYears <= 0) return { status: "no_policy" };
  const eligibleAt = addYearsUtc(i.closedAt, i.policyYears);
  const eligibleOn = eligibleAt.toISOString().slice(0, 10);
  return (i.now ?? new Date()).getTime() >= eligibleAt.getTime() ? { status: "eligible", eligibleOn } : { status: "within_retention", eligibleOn };
}

export const MIN_REASON_LENGTH = 10;
export const validReason = (r: string | null | undefined) => (r ?? "").trim().length >= MIN_REASON_LENGTH;
