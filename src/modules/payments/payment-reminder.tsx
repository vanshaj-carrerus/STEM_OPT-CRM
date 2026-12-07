"use client";

import { useActionState, useState } from "react";
import { BellRing } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { FormAlert, SubmitButton } from "@/components/ui/form";
import { setPaymentReminderAction, type PaymentFormState } from "@/app/(app)/payments/actions";
import { ReminderFields } from "./reminder-fields";

/** Set, move or clear the payment reminder after the payment was created (any time before it settles or is voided). */
export function PaymentReminderButton({ paymentId, reminderDate, reminderOffsets }: { paymentId: string; reminderDate: string | null; reminderOffsets: number[] }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<PaymentFormState, FormData>(async (prev, fd) => {
    const next = await setPaymentReminderAction(prev, fd);
    if (next.saved) setOpen(false);
    return next;
  }, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <BellRing className="h-4 w-4" /> {reminderDate ? "Change reminder" : "Set reminder"}
        </Button>
      </DialogTrigger>
      <DialogContent title="Payment reminder" description="Pick the date this payment should be done by and when to be reminded. Reminders stop automatically once the payment is paid, reconciled or cancelled.">
        <form action={action} className="space-y-4">
          <input type="hidden" name="id" value={paymentId} />
          <FormAlert error={state.error} />
          <ReminderFields idPrefix="dlg-rem" defaultDate={reminderDate} defaultOffsets={reminderOffsets} errors={state.fieldErrors} />
          <div className="flex justify-end">
            <SubmitButton pendingText="Saving…">Save reminder</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
