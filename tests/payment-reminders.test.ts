import { describe, expect, it } from "vitest";
import {
  DEFAULT_PAYMENT_REMINDER_OFFSETS,
  isReminderEditable,
  offsetsLabel,
  parseReminderOffsets,
  paymentNotice,
  reminderDateError,
} from "@/lib/payments/reminder-rules";
import { buildPaymentFields, paymentInputSchema } from "@/lib/payments/schema";
import { offsetsFor, planReminders, taskLink, taskOwnOffsets, type PlanCandidate, type PlanTask, type PlanUser } from "@/lib/reminders/plan";

describe("reminder schedule parsing", () => {
  it("parses a comma list, de-duplicates and sorts most distant first", () => {
    expect(parseReminderOffsets("1, 7;3 7,0")).toEqual({ ok: true, offsets: [7, 3, 1, 0] });
  });
  it("empty input falls back to the default schedule", () => {
    expect(parseReminderOffsets("")).toEqual({ ok: true, offsets: [...DEFAULT_PAYMENT_REMINDER_OFFSETS] });
    expect(parseReminderOffsets(undefined)).toEqual({ ok: true, offsets: [...DEFAULT_PAYMENT_REMINDER_OFFSETS] });
  });
  it("rejects non-numbers, negatives, decimals and absurd values", () => {
    for (const bad of ["abc", "-1", "1.5", "7,x", "400"]) expect(parseReminderOffsets(bad).ok).toBe(false);
  });
  it("labels the schedule for humans", () => {
    expect(offsetsLabel([7, 0])).toBe("7d before, on the day");
  });
});

describe("reminder date + editability", () => {
  it("rejects a date in the past, accepts today and later", () => {
    expect(reminderDateError("2026-12-01", "2026-12-06")).toMatch(/in the past/);
    expect(reminderDateError("2026-12-06", "2026-12-06")).toBeNull();
    expect(reminderDateError(null, "2026-12-06")).toBeNull();
  });
  it("can be changed until the payment settles or is voided", () => {
    for (const s of ["draft", "awaiting_approval", "approved", "submitted", "processing", "failed"] as const) expect(isReminderEditable(s)).toBe(true);
    for (const s of ["paid", "reconciled", "cancelled", "reversed"] as const) expect(isReminderEditable(s)).toBe(false);
  });
});

describe("payment input carries the reminder", () => {
  const base = { candidateId: "c1", type: "ria_transfer", amount: "100.00", currency: "USD", reason: "Payroll remittance", recipientName: "Rec", recipientDestination: "****1234" };
  it("is optional — existing payloads still build with no reminder", () => {
    const f = buildPaymentFields(paymentInputSchema.parse(base));
    expect(f.reminderDate).toBeNull();
    expect(f.reminderOffsets).toEqual([]);
  });
  it("stores the date and a normalised custom schedule", () => {
    const f = buildPaymentFields(paymentInputSchema.parse({ ...base, reminderDate: "2026-12-20", reminderOffsets: "1,7,3" }));
    expect(f.reminderDate).toBe("2026-12-20");
    expect(f.reminderOffsets).toEqual([7, 3, 1]);
  });
  it("a date with no schedule gets the default one", () => {
    const f = buildPaymentFields(paymentInputSchema.parse({ ...base, reminderDate: "2026-12-20" }));
    expect(f.reminderOffsets).toEqual([...DEFAULT_PAYMENT_REMINDER_OFFSETS]);
  });
  it("blank form fields mean no reminder, and the schedule is ignored without a date", () => {
    const f = buildPaymentFields(paymentInputSchema.parse({ ...base, reminderDate: "", reminderOffsets: "7,3" }));
    expect(f.reminderDate).toBeNull();
    expect(f.reminderOffsets).toEqual([]);
  });
  it("rejects a malformed date or schedule with field errors", () => {
    expect(() => buildPaymentFields(paymentInputSchema.parse({ ...base, reminderDate: "20/12/2026" }))).toThrow();
    try {
      buildPaymentFields(paymentInputSchema.parse({ ...base, reminderDate: "2026-12-20", reminderOffsets: "soon" }));
      expect.unreachable();
    } catch (e) {
      expect((e as { fieldErrors?: Record<string, string> }).fieldErrors?.reminderOffsets).toBeTruthy();
    }
  });
});

describe("lifecycle notices", () => {
  const i = { amountLabel: "100 USD", candidateLabel: "CND-1 · Ada", link: "/payments/p1" };
  it("approvers are told when approval is needed; the people involved hear about the rest", () => {
    expect(paymentNotice({ ...i, toStatus: "awaiting_approval", kind: "approval_requested" })?.audience).toBe("approvers");
    for (const s of ["approved", "submitted", "paid", "failed", "cancelled", "reversed", "reconciled"] as const) {
      expect(paymentNotice({ ...i, toStatus: s, kind: "status_change" })?.audience).toBe("involved");
    }
  });
  it("initiation (submitted) is its own notice; failures are escalations", () => {
    expect(paymentNotice({ ...i, toStatus: "submitted", kind: "status_change" })?.title).toBe("Payment initiated");
    expect(paymentNotice({ ...i, toStatus: "failed", kind: "status_change" })?.kind).toBe("escalation");
  });
  it("a new draft only tells the candidate owner; draft from another path is silent", () => {
    expect(paymentNotice({ ...i, toStatus: "draft", kind: "created" })?.audience).toBe("owner_only");
    expect(paymentNotice({ ...i, toStatus: "draft", kind: "edited" })).toBeNull();
  });
});

/* ------------------ the daily job honours a payment's own schedule ------------------ */

const users = new Map<string, PlanUser>([["u1", { id: "u1", role: "finance_operator", active: true, teamLeadId: null }]]);
const cand: PlanCandidate = { id: "c1", name: "Asha Rao", email: "asha@example.com", ownerId: null };
const candidates = new Map([[cand.id, cand]]);
const payTask = (over: Partial<PlanTask> = {}): PlanTask => ({
  id: "t1", candidateId: "c1", kind: "payment", refKey: "payment-reminder:p1", title: "Payment due: Ria transfer · 100 USD", dueDate: "2026-12-20",
  status: "open", ownerId: "u1", escalationLevel: 0, today: "2026-12-10", meta: { paymentId: "p1", paymentReminder: true, reminderOffsets: [3, 1] }, ...over,
});
const plan = (tasks: PlanTask[]) => planReminders({ tasks, candidates, users, existingKeys: new Set(), staffEmailEnabled: true, candidateEmailEnabled: false });

describe("daily job + payment reminder tasks", () => {
  it("a task's own offsets win over the global defaults", () => {
    expect(taskOwnOffsets({ meta: { reminderOffsets: [1, 3, 3] } })).toEqual([3, 1]);
    expect(taskOwnOffsets({ meta: { reminderOffsets: [] } })).toBeNull();
    expect(taskOwnOffsets({})).toBeNull();
    expect(offsetsFor({ kind: "payment", meta: { reminderOffsets: [3, 1] } }, [30, 14, 7, 3, 1, 0])).toEqual([3, 1]);
    // tasks without their own schedule are untouched
    expect(offsetsFor({ kind: "payment", meta: { exception: "failed" } }, [30, 14, 7, 3, 1, 0])).toEqual([30, 14, 7, 3, 1, 0]);
  });
  it("10 days out with a [3,1] schedule: nothing is due yet (the global 14-day offset does not fire)", () => {
    expect(plan([payTask()])).toEqual([]);
  });
  it("3 days out: the 3-day reminder goes in-app + email, linking straight to the payment", () => {
    const sends = plan([payTask({ today: "2026-12-17" })]).filter((p) => p.mode === "send");
    expect(sends.map((p) => p.channel).sort()).toEqual(["email", "in_app"]);
    expect(sends.every((p) => p.offset === "3" && p.recipientIds.join() === "u1" && p.payload.link === "/payments/p1")).toBe(true);
  });
  it("past the date it escalates (the open payment is overdue)", () => {
    const p = plan([payTask({ today: "2026-12-22" })]);
    expect(p.some((x) => x.kind === "escalation")).toBe(true);
  });
  it("only payment-reminder tasks link to the payment; exception tasks keep their candidate link", () => {
    expect(taskLink({ kind: "payment", candidateId: "c1", meta: { paymentId: "p1", paymentReminder: true } })).toBe("/payments/p1");
    expect(taskLink({ kind: "payment", candidateId: "c1", meta: { paymentId: "p1", exception: "failed" } })).toBe("/candidates/c1?tab=tasks");
  });
});
