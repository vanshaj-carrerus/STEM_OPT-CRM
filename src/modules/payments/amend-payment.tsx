"use client";

import { useActionState, useState } from "react";
import { Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormAlert, Input, SubmitButton } from "@/components/ui/form";
import { amendPaymentAction, type PaymentFormState } from "@/app/(app)/payments/actions";

export interface AmendablePayment {
  id: string;
  providerReference: string | null;
  paidAt: string | null;
  reason: string;
  invoiceRef: string | null;
  payPeriodStart: string | null;
  payPeriodEnd: string | null;
}

/** Manual correction after Draft: references, paid date, purpose, invoice and pay period — each with a reason and history. */
export function AmendPaymentButton({ payment }: { payment: AmendablePayment }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<PaymentFormState, FormData>(async (prev, fd) => {
    const next = await amendPaymentAction(prev, fd);
    if (next.saved) setOpen(false);
    return next;
  }, {});
  const fe = state.fieldErrors ?? {};
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          <Wrench className="h-4 w-4" /> Correct details
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Correct payment details"
        description="Fix a mistyped reference, date, purpose, invoice or pay period without redoing the payment. Amount, currency, fee, FX and payee stay locked — use a linked return/correction (or cancel and create a new payment) for those. Every change keeps its before/after and your reason."
      >
        <form action={action} className="space-y-3">
          <input type="hidden" name="id" value={payment.id} />
          <FormAlert error={state.error} />
          <Field label="Provider / bank reference" htmlFor="am-ref" error={fe.providerReference}>
            <Input id="am-ref" name="providerReference" defaultValue={payment.providerReference ?? ""} maxLength={64} />
          </Field>
          {payment.paidAt && (
            <Field label="Paid date" htmlFor="am-paid" error={fe.paidAt}>
              <Input id="am-paid" name="paidAt" type="date" defaultValue={payment.paidAt.slice(0, 10)} />
            </Field>
          )}
          <Field label="Purpose / reason" htmlFor="am-reason" error={fe.reason}>
            <Input id="am-reason" name="reason" defaultValue={payment.reason} maxLength={300} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Invoice ref" htmlFor="am-inv" error={fe.invoiceRef}>
              <Input id="am-inv" name="invoiceRef" defaultValue={payment.invoiceRef ?? ""} maxLength={60} />
            </Field>
            <Field label="Pay period start" htmlFor="am-ps" error={fe.payPeriodStart}>
              <Input id="am-ps" name="payPeriodStart" type="date" defaultValue={payment.payPeriodStart ?? ""} />
            </Field>
            <Field label="Pay period end" htmlFor="am-pe" error={fe.payPeriodEnd}>
              <Input id="am-pe" name="payPeriodEnd" type="date" defaultValue={payment.payPeriodEnd ?? ""} />
            </Field>
          </div>
          <Field label="Why are you changing this?" htmlFor="am-why" required error={fe.changeReason}>
            <Input id="am-why" name="changeReason" required minLength={5} maxLength={300} placeholder="e.g. typo in the Ria transfer ID" />
          </Field>
          <div className="flex justify-end">
            <SubmitButton pendingText="Saving…">Save correction</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
