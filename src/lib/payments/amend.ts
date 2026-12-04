import { z } from "zod";
import { connectDb } from "@/lib/db/connect";
import { Payment, type IPayment } from "@/lib/db/models/payment";
import type { SessionUser } from "@/lib/auth/session";
import { ForbiddenError, can } from "@/lib/rbac/can";
import { isDateOnly } from "@/lib/compliance/dates";
import { appendPaymentEvent, auditPayment, loadPaymentFor } from "./core";
import { PaymentConflictError, PaymentError } from "./errors";
import { cardNumberError, validateProviderReference } from "./destination";

/**
 * MANUAL correction of a payment after it has left Draft — so nobody is stuck when a reference was mistyped or a date
 * was recorded wrongly. What can change here, every time with a mandatory reason and field-level history:
 *   providerReference · paid date · purpose (reason) · invoice ref · pay period
 * What can NOT change: amount, currency, fee, FX, payee (name / destination), type, candidate. Those were approved as
 * money; correct them with a linked partial / return / correction event, or cancel and create a new linked payment.
 */
const blank = (v: unknown) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const opt = <T extends z.ZodType>(s: T) => z.preprocess(blank, s.optional());

export const amendPaymentSchema = z.object({
  changeReason: z.string().trim().min(5, "Say why you are changing this (at least 5 characters)").max(300),
  providerReference: opt(z.string().trim().max(64)),
  paidAt: opt(z.string().max(30)),
  reason: opt(z.string().trim().min(3).max(300)),
  invoiceRef: opt(z.string().trim().max(60)),
  payPeriodStart: opt(z.string().max(10)),
  payPeriodEnd: opt(z.string().max(10)),
});
export type AmendPaymentInput = z.input<typeof amendPaymentSchema>;

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : null);

export async function amendPayment(actor: SessionUser, id: string, raw: AmendPaymentInput) {
  if (!can(actor, "payments.prepare") && !can(actor, "payments.submit") && !can(actor, "payments.reconcile")) throw new ForbiddenError();
  const parsed = amendPaymentSchema.safeParse(raw);
  if (!parsed.success) {
    const fieldErrors = Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0] ?? "form"), i.message]));
    throw new PaymentError(parsed.error.issues[0].message, 422, "validation", fieldErrors);
  }
  const input = parsed.data;
  const p = await loadPaymentFor(actor, id);
  if (p.status === "draft") throw new PaymentError("This payment is still a draft — use Edit instead.", 409, "use_edit");
  if (p.status === "cancelled") throw new PaymentError("A cancelled payment is a closed record. Create a new payment if one is needed.", 409, "illegal_state");

  const errors: Record<string, string> = {};
  const set: Record<string, unknown> = {};
  const changes: Record<string, { from: string | null; to: string | null }> = {};
  const note = (k: string, from: unknown, to: unknown) => (changes[k] = { from: from == null ? null : String(from), to: to == null ? null : String(to) });

  if (input.providerReference !== undefined && input.providerReference !== (p.providerReference ?? "")) {
    const v = validateProviderReference(input.providerReference);
    if (!v.ok) errors.providerReference = v.error!;
    else {
      set.providerReference = v.value;
      note("providerReference", p.providerReference, v.value);
    }
  }
  if (input.paidAt !== undefined) {
    if (!p.paidAt) errors.paidAt = "This payment has not been marked Paid yet.";
    else {
      const t = new Date(input.paidAt);
      if (Number.isNaN(t.getTime())) errors.paidAt = "Enter a valid date";
      else if (t.getTime() > Date.now() + 5 * 60_000) errors.paidAt = "Paid date cannot be in the future";
      else if (iso(t) !== iso(p.paidAt)) {
        set.paidAt = t;
        note("paidAt", iso(p.paidAt), iso(t));
      }
    }
  }
  if (input.reason !== undefined && input.reason !== p.reason) {
    const e = cardNumberError(input.reason, "Purpose");
    if (e) errors.reason = e;
    else {
      set.reason = input.reason;
      note("reason", p.reason, input.reason);
    }
  }
  if (input.invoiceRef !== undefined && input.invoiceRef !== (p.invoiceRef ?? "")) {
    set.invoiceRef = input.invoiceRef;
    note("invoiceRef", p.invoiceRef, input.invoiceRef);
  }
  const start = input.payPeriodStart ?? p.payPeriodStart ?? undefined;
  const end = input.payPeriodEnd ?? p.payPeriodEnd ?? undefined;
  for (const [k, v] of [["payPeriodStart", input.payPeriodStart], ["payPeriodEnd", input.payPeriodEnd]] as const) {
    if (v !== undefined && !isDateOnly(v)) errors[k] = "Enter a valid date";
  }
  if (!errors.payPeriodStart && !errors.payPeriodEnd) {
    if (start && end && end < start) errors.payPeriodEnd = "The pay period end cannot be before its start";
    else {
      if (input.payPeriodStart !== undefined && input.payPeriodStart !== p.payPeriodStart) {
        set.payPeriodStart = input.payPeriodStart;
        note("payPeriodStart", p.payPeriodStart, input.payPeriodStart);
      }
      if (input.payPeriodEnd !== undefined && input.payPeriodEnd !== p.payPeriodEnd) {
        set.payPeriodEnd = input.payPeriodEnd;
        note("payPeriodEnd", p.payPeriodEnd, input.payPeriodEnd);
      }
    }
  }
  if (Object.keys(errors).length) throw new PaymentError("Please correct the highlighted fields.", 422, "validation", errors);
  if (!Object.keys(set).length) throw new PaymentError("Nothing was changed — enter at least one corrected value.", 422, "validation", { form: "Nothing changed" });

  await connectDb();
  let after: IPayment | null;
  try {
    after = await Payment.findOneAndUpdate(
      { _id: id, status: p.status },
      { $set: { ...set, lastAmendedAt: new Date(), lastAmendedBy: actor.id }, $inc: { amendmentCount: 1 } },
      { returnDocument: "after" },
    ).lean<IPayment>();
  } catch (err) {
    if ((err as { code?: number }).code === 11000) throw new PaymentError("That provider/bank reference is already recorded on another payment.", 409, "duplicate_reference", { providerReference: "Already used on another payment" });
    throw err;
  }
  if (!after) throw new PaymentConflictError();

  await appendPaymentEvent({
    paymentId: id, candidateId: p.candidateId, kind: "edited", actorId: actor.id, reason: input.changeReason,
    meta: { amended: true, status: p.status, changes },
  });
  await auditPayment(actor, "update", after, `Amended ${Object.keys(changes).join(", ")} on a ${p.status} payment`, {
    reason: input.changeReason,
    before: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.from])),
    after: Object.fromEntries(Object.entries(changes).map(([k, v]) => [k, v.to])),
  });
  return after;
}
