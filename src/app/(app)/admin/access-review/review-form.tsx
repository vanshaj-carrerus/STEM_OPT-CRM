"use client";

import { useActionState } from "react";
import { completeReviewAction, type ReviewFormState } from "./actions";
import { Field, FormAlert, SubmitButton, Textarea } from "@/components/ui/form";

export function ReviewForm({ flagged }: { flagged: number }) {
  const [state, action] = useActionState<ReviewFormState, FormData>(completeReviewAction, {});
  return (
    <form action={action} className="space-y-3 p-4">
      <FormAlert error={state.error} message={state.ok ? "Access review recorded." : undefined} />
      <Field
        label="Review notes"
        htmlFor="notes"
        required
        hint={flagged > 0 ? `${flagged} account(s) are flagged above — note what you decided (kept, disabled, access removed).` : "Nothing is flagged. Record that you confirmed every account and role is still appropriate."}
      >
        <Textarea id="notes" name="notes" rows={3} required minLength={10} />
      </Field>
      <SubmitButton pendingText="Recording…">Sign off access review</SubmitButton>
    </form>
  );
}
