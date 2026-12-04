"use client";

import { useActionState } from "react";
import { disposeAction, placeHoldAction, releaseHoldAction, type RetentionFormState } from "./actions";
import { Field, FormAlert, Input, SubmitButton, Textarea } from "@/components/ui/form";

export function PlaceHoldForm() {
  const [state, action] = useActionState<RetentionFormState, FormData>(placeHoldAction, {});
  return (
    <form action={action} className="space-y-3 p-4">
      <FormAlert error={state.error} message={state.ok ? state.message : undefined} />
      <Field label="Candidate code" htmlFor="candidateCode" required hint="For example CND-000123. A hold freezes every document and record of that candidate.">
        <Input id="candidateCode" name="candidateCode" required autoComplete="off" />
      </Field>
      <Field label="Reason" htmlFor="hold-reason" required hint="Matter, audit or counsel instruction.">
        <Textarea id="hold-reason" name="reason" rows={2} required minLength={10} />
      </Field>
      <SubmitButton pendingText="Placing…">Place legal hold</SubmitButton>
    </form>
  );
}

export function ReleaseHoldForm({ holdId }: { holdId: string }) {
  const [state, action] = useActionState<RetentionFormState, FormData>(releaseHoldAction, {});
  if (state.ok) return <p className="text-xs text-success">{state.message}</p>;
  return (
    <form action={action} className="flex flex-wrap items-end gap-2">
      <input type="hidden" name="holdId" value={holdId} />
      <Input name="reason" placeholder="Release reason (min. 10 characters)" required minLength={10} className="w-64" aria-label="Release reason" />
      <SubmitButton variant="outline" size="sm" pendingText="Releasing…">
        Release
      </SubmitButton>
      {state.error && <span className="basis-full text-xs text-danger">{state.error}</span>}
    </form>
  );
}

export interface EligibleRow {
  documentId: string;
  candidateCode: string;
  candidateName: string;
  typeLabel: string;
  version: number;
  fileName: string;
  closedAt: string;
  eligibleOn: string;
}

export function DisposeForm({ rows }: { rows: EligibleRow[] }) {
  const [state, action] = useActionState<RetentionFormState, FormData>(disposeAction, {});
  return (
    <form action={action} className="space-y-3">
      <FormAlert error={state.error} message={state.ok ? state.message : undefined} />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-xs text-muted-foreground">
              <th className="w-8 px-3 py-2" />
              <th className="px-3 py-2">Candidate</th>
              <th className="px-3 py-2">Document</th>
              <th className="px-3 py-2">Closed</th>
              <th className="px-3 py-2">Eligible since</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.documentId} className="border-b last:border-0">
                <td className="px-3 py-2">
                  <input type="checkbox" name="documentId" value={r.documentId} aria-label={`Select ${r.fileName}`} />
                </td>
                <td className="px-3 py-2">
                  {r.candidateName} <span className="text-xs text-muted-foreground">{r.candidateCode}</span>
                </td>
                <td className="px-3 py-2">
                  {r.typeLabel} v{r.version}
                  <span className="block text-xs text-muted-foreground">{r.fileName}</span>
                </td>
                <td className="px-3 py-2 text-muted-foreground">{r.closedAt}</td>
                <td className="px-3 py-2 text-muted-foreground">{r.eligibleOn}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid gap-3 px-3 sm:grid-cols-2">
        <Field label="Reason / counsel approval reference" htmlFor="dispose-reason" required>
          <Input id="dispose-reason" name="reason" required minLength={10} autoComplete="off" />
        </Field>
        <Field label="Type DELETE to confirm" htmlFor="confirm" required hint="Permanent: the encrypted file is removed. The record stays as a tombstone.">
          <Input id="confirm" name="confirm" required autoComplete="off" />
        </Field>
      </div>
      <div className="px-3 pb-3">
        <SubmitButton variant="outline" className="text-danger" pendingText="Disposing…">
          Dispose of selected files
        </SubmitButton>
      </div>
    </form>
  );
}
