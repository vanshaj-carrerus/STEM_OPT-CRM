"use client";

import { useActionState, useState } from "react";
import { Pencil } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Field, FormAlert, Input, Select, SubmitButton } from "@/components/ui/form";
import { updateDocumentDetailsAction, type DetailsState } from "./actions";

export interface EditableDocument {
  id: string;
  type: string;
  title?: string;
  issueDate?: string;
  expiryDate?: string;
  restricted: boolean;
}

/** Fix the details of a document without re-uploading it. Reclassifying a verified document sends it back to review. */
export function EditDocumentDetails({ doc, typeOptions }: { doc: EditableDocument; typeOptions: { value: string; label: string }[] }) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<DetailsState, FormData>(async (prev, fd) => {
    const next = await updateDocumentDetailsAction(prev, fd);
    if (next.saved) setOpen(false);
    return next;
  }, {});
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="ghost" size="sm">
          <Pencil className="h-3.5 w-3.5" /> Edit details
        </Button>
      </DialogTrigger>
      <DialogContent title="Edit document details" description="Correct a wrong date, title or type without re-uploading the file. The change and your reason are kept in the history; re-classifying a verified document sends it back to review.">
        <form action={action} className="space-y-3">
          <input type="hidden" name="documentId" value={doc.id} />
          <FormAlert error={state.error} />
          <Field label="Title" htmlFor={`dt-${doc.id}`}>
            <Input id={`dt-${doc.id}`} name="title" defaultValue={doc.title ?? ""} maxLength={120} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Issue date" htmlFor={`di-${doc.id}`}>
              <Input id={`di-${doc.id}`} name="issueDate" type="date" defaultValue={doc.issueDate ?? ""} />
            </Field>
            <Field label="Expiry date" htmlFor={`de-${doc.id}`}>
              <Input id={`de-${doc.id}`} name="expiryDate" type="date" defaultValue={doc.expiryDate ?? ""} />
            </Field>
          </div>
          {doc.expiryDate && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="clearExpiry" /> This document has no expiry date (remove it)
            </label>
          )}
          {!doc.restricted && typeOptions.length > 0 && (
            <Field label="Document type" htmlFor={`dy-${doc.id}`}>
              <Select id={`dy-${doc.id}`} name="type" defaultValue={doc.type}>
                {typeOptions.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Why are you changing this?" htmlFor={`dr-${doc.id}`} required>
            <Input id={`dr-${doc.id}`} name="reason" required minLength={5} maxLength={300} placeholder="e.g. expiry date read from the wrong line" />
          </Field>
          <div className="flex justify-end">
            <SubmitButton pendingText="Saving…">Save changes</SubmitButton>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
