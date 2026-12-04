"use client";

import { useActionState, useState } from "react";
import { Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormAlert, Input, SubmitButton, Textarea } from "@/components/ui/form";
import type { ActionResult } from "@/lib/payroll/errors";
import { updateBatchDetailsAction } from "@/app/(app)/payroll/actions";

export interface EditableBatch {
  id: string;
  status: string;
  editable: boolean; // pay period / company reference can still change
  payPeriod: { start: string; end: string; payDate: string };
  companyRef?: string | null;
  externalRef?: string | null;
  payStatementRef?: string | null;
  notes?: string | null;
  providerEvidenceNote?: string | null;
  needsReason: boolean;
}

/** Correct a batch by hand, at any stage, with a reason and history. Amounts are never edited here (use a linked correction batch). */
export function EditBatchDetails({ batch }: { batch: EditableBatch }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<ActionResult, FormData>(async (prev, fd) => {
    const r = await updateBatchDetailsAction(prev, fd);
    if (r.ok) setOpen(false);
    return r;
  }, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <Wrench className="h-4 w-4" /> Edit details
        </Button>
      </DialogTrigger>
      <DialogContent
        title="Edit batch details"
        description={
          batch.editable
            ? "Change the pay period, company reference, notes or provider references. Changing the period of an approved batch sends it back for a fresh approval by someone else."
            : "Pay period and company are locked once a batch is with Gusto. You can still correct notes and the provider references (e.g. a mistyped Gusto payroll ID). Amounts change only through a linked correction batch."
        }
      >
        <form action={action} className="space-y-3">
          <input type="hidden" name="batchId" value={batch.id} />
          <FormAlert error={state.error} />
          {batch.editable && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Period start" htmlFor="eb-s">
                  <Input id="eb-s" name="payPeriodStart" type="date" defaultValue={batch.payPeriod.start} />
                </Field>
                <Field label="Period end" htmlFor="eb-e">
                  <Input id="eb-e" name="payPeriodEnd" type="date" defaultValue={batch.payPeriod.end} />
                </Field>
                <Field label="Pay date" htmlFor="eb-p">
                  <Input id="eb-p" name="payDate" type="date" defaultValue={batch.payPeriod.payDate} />
                </Field>
              </div>
              <Field label="Gusto company reference" htmlFor="eb-c">
                <Input id="eb-c" name="companyRef" defaultValue={batch.companyRef ?? ""} maxLength={128} />
              </Field>
            </>
          )}
          <Field label="Gusto payroll ID (provider reference)" htmlFor="eb-x">
            <Input id="eb-x" name="externalRef" defaultValue={batch.externalRef ?? ""} maxLength={128} />
          </Field>
          <Field label="Pay-statement reference" htmlFor="eb-ps">
            <Input id="eb-ps" name="payStatementRef" defaultValue={batch.payStatementRef ?? ""} maxLength={128} />
          </Field>
          {batch.status === "processed" || batch.providerEvidenceNote ? (
            <Field label="Provider evidence note" htmlFor="eb-ev">
              <Textarea id="eb-ev" name="providerEvidenceNote" rows={2} defaultValue={batch.providerEvidenceNote ?? ""} maxLength={1000} />
            </Field>
          ) : null}
          <Field label="Notes" htmlFor="eb-n">
            <Textarea id="eb-n" name="notes" rows={2} defaultValue={batch.notes ?? ""} maxLength={1000} />
          </Field>
          <Field label="Why are you changing this?" htmlFor="eb-why" required={batch.needsReason} hint={batch.needsReason ? "Required at this stage and kept in the history." : "Optional now; kept in the history."}>
            <Input id="eb-why" name="changeReason" required={batch.needsReason} minLength={batch.needsReason ? 5 : undefined} maxLength={300} />
          </Field>
          <div className="flex justify-end">
            <SubmitButton pendingText="Saving…">Save changes</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
